import { Injectable, NotFoundException } from '@nestjs/common';
import {
  calcDemand,
  counterKwhFactor,
  DEMAND_CHECK_UNREADABLE_REASON,
  DEMAND_COUNTER_KEY,
  demandLabel,
  demandText,
  DemandResult,
  retiredIdsForWindow,
  utilityIncomerDeviceIds,
} from '@qtech-ems/contracts';
import { HierarchyRepository } from '../app-db/app.repositories';
import { QueryReader } from '../common/query-reader';
import { HistoryRepository } from '../history/history.repository';
import { SettingsService } from '../settings/settings.service';

const MAX_RANGE_MS = 32 * 86_400_000;

export interface DemandQuery {
  siteId?: string;
  from: Date;
  to: Date;
}

export function parseDemandQuery(q: Record<string, unknown>): DemandQuery {
  const r = new QueryReader(q);
  const siteId = r.id('siteId', false);
  const from = r.instant('from', true);
  const to = r.instant('to', true);
  if (r.ok && !(to!.getTime() > from!.getTime())) r.fail('to must be after from');
  if (r.ok && to!.getTime() - from!.getTime() > MAX_RANGE_MS)
    r.fail('time span must not exceed 32 days');
  r.done();
  return { siteId, from: from!, to: to! };
}

/**
 * The one demand figure (F-2): the energy of every finished interval of the utility incomers, summed minute by minute
 * (A7), divided by the interval length. Every screen, report and alarm reads it from here.
 */
@Injectable()
export class DemandService {
  constructor(
    private readonly hierarchy: HierarchyRepository,
    private readonly history: HistoryRepository,
    private readonly settings: SettingsService,
  ) {}

  async demand(q: DemandQuery, now: Date = new Date()): Promise<DemandResult> {
    const ids = q.siteId !== undefined ? [q.siteId] : await this.hierarchy.listSiteIds();
    if (ids.length !== 1 || !(await this.hierarchy.siteExists(ids[0]!))) {
      throw new NotFoundException(
        q.siteId !== undefined
          ? `site "${q.siteId}" not found`
          : 'siteId is required (no single site)',
      );
    }
    const siteId = ids[0]!;
    const warnings: string[] = [];
    const setup = await this.settings.demandSetup(siteId);
    const label = demandLabel(setup, 'Max demand');

    const nodes = (await this.hierarchy.getCurrent(siteId)).nodes;
    const devices = await this.history.listDevices();
    const retired = retiredIdsForWindow(
      devices.map((d) => ({ id: d.id, enabled: d.enabled, retiredAt: d.retired_at })),
      q.from,
      q.to,
    );
    const src = utilityIncomerDeviceIds(nodes, retired);
    for (const e of src.excluded)
      warnings.push(
        `Incomer "${e.deviceId}" is on a ${e.supplyType} supply: not counted for billing demand`,
      );
    if (src.utility.length === 0) warnings.push('No utility incomer meter found in the hierarchy');

    const tags = await this.history.findTags(
      src.utility.map((d) => [d, DEMAND_COUNTER_KEY] as const),
    );
    const byDevice = new Map(tags.map((t) => [t.device_id, t]));
    const tagIds: number[] = [];
    const factors: number[] = [];
    const noCounter: string[] = [];
    for (const d of src.utility) {
      const t = byDevice.get(d);
      const f = t && t.is_counter ? counterKwhFactor(t.unit) : null;
      if (!t || f === null) {
        noCounter.push(d);
        warnings.push(
          `Incomer "${d}" has no usable "${DEMAND_COUNTER_KEY}" kWh counter: its intervals are not measured`,
        );
        continue;
      }
      tagIds.push(t.id);
      factors.push(f);
    }

    const rows =
      tagIds.length > 0 ? await this.history.demandMinutes(tagIds, factors, q.from, q.to) : [];
    const calc = calcDemand(
      rows.map((r) => ({ ms: r.ts.getTime(), kwh: r.kwh, nOk: r.n_ok })),
      src.utility.length,
      setup,
      q.from.getTime(),
      q.to.getTime(),
      now.getTime(),
    );
    const iso = (ms: number) => new Date(ms).toISOString();
    return {
      siteId,
      from: q.from.toISOString(),
      to: q.to.toISOString(),
      setup,
      label,
      sources: { deviceIds: src.utility, excluded: src.excluded, noCounter },
      intervals: { total: calc.total, measured: calc.total - calc.skipped, skipped: calc.skipped },
      peak: calc.peak
        ? { kw: calc.peak.kw!, start: iso(calc.peak.startMs), end: iso(calc.peak.endMs) }
        : null,
      lastFinished: calc.lastFinished
        ? {
            kw: calc.lastFinished.kw,
            start: iso(calc.lastFinished.startMs),
            end: iso(calc.lastFinished.endMs),
          }
        : null,
      text: demandText(label, calc.peak ? calc.peak.kw! : null, calc.skipped),
      // A5: the shipped templates carry no register for the meter's own demand interval, method or clock
      meterCheck: { status: 'not_comparable', reason: DEMAND_CHECK_UNREADABLE_REASON },
      warnings,
    };
  }
}
