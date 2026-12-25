import { Injectable, NotFoundException } from '@nestjs/common';
import {
  calcDemand,
  counterKwhFactor,
  DEMAND_CHECK_UNREADABLE_REASON,
  DEMAND_COUNTER_KEY,
  demandLabel,
  DemandMinute,
  demandText,
  DemandResult,
  retirementCutAt,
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
    const devices = (await this.history.listDevices()).map((d) => ({
      id: d.id,
      enabled: d.enabled,
      retiredAt: d.retired_at,
    }));
    // The meters that are expected change at a retirement date: each part of the range between two dates has its own
    // (a retired meter counts only before its date, OD-05).
    const cuts = devices.flatMap((d) => {
      const at = retirementCutAt(d, q.to)?.getTime();
      return at !== undefined && at > q.from.getTime() ? [at] : [];
    });
    const edges = [q.from.getTime(), ...[...new Set(cuts)].sort((a, b) => a - b), q.to.getTime()];
    const retiring = new Set(devices.filter((d) => !d.enabled && d.retiredAt).map((d) => d.id));
    const parts = edges.slice(1).map((end, i) => {
      const start = edges[i]!;
      const retired = retiredIdsForWindow(devices, start, end);
      return { start, end, src: utilityIncomerDeviceIds(nodes, retired, retiring) };
    });

    const tags = await this.history.findTags(
      [...new Set(parts.flatMap((p) => p.src.utility))].map(
        (d) => [d, DEMAND_COUNTER_KEY] as const,
      ),
    );
    const counters = new Map<string, { id: number; factor: number; stepKwh: number }>();
    for (const t of tags) {
      const factor = t.is_counter ? counterKwhFactor(t.unit) : null;
      // readings are saved in `unit`; the meter's own step is that unit times counter_factor (a MWh meter: Wh, 1000000)
      if (factor !== null)
        counters.set(t.device_id, {
          id: t.id,
          factor,
          stepKwh: factor * Number(t.counter_factor ?? 1),
        });
    }

    const sources = new Set<string>();
    const noCounter = new Set<string>();
    const excluded = new Map<string, string>();
    const mixed = new Map<string, string>();
    const unmetered = new Map<string, string>();
    const minutes: DemandMinute[] = [];
    for (const { start, end, src } of parts) {
      for (const d of src.utility) {
        sources.add(d);
        if (!counters.has(d)) noCounter.add(d);
      }
      for (const e of src.excluded) excluded.set(e.deviceId, e.supplyType);
      for (const m of src.mixed) mixed.set(m.deviceId, m.supplyType);
      for (const u of src.unmetered) unmetered.set(u.nodeId, u.name);
      // no partial sum: a branch without a Total, or a meter without a counter, leaves the part not measured
      const usable =
        src.utility.length > 0 &&
        src.unmetered.length === 0 &&
        src.utility.every((d) => counters.has(d));
      if (!usable) continue;
      const rows = await this.history.demandMinutes(
        src.utility.map((d) => counters.get(d)!.id),
        src.utility.map((d) => counters.get(d)!.factor),
        new Date(start),
        new Date(end),
      );
      for (const r of rows)
        if (r.n_ok === src.utility.length) minutes.push({ ms: r.ts.getTime(), kwh: r.kwh, nOk: 1 });
    }

    for (const [d, type] of excluded)
      warnings.push(`Incomer "${d}" is on a ${type} supply: not counted for billing demand`);
    for (const [d, type] of mixed)
      warnings.push(
        `Total meter "${d}" sits above a ${type} supply: the figure may include ${type} energy`,
      );
    for (const name of unmetered.values())
      warnings.push(
        `"${name}" has meters but no Total meter: no demand figure is given (feeders never equal the bill)`,
      );
    if (sources.size === 0) warnings.push('No utility incomer meter found in the hierarchy');
    for (const d of noCounter)
      warnings.push(
        `Incomer "${d}" has no usable "${DEMAND_COUNTER_KEY}" kWh counter: its intervals are not measured`,
      );
    for (const d of sources)
      if ((counters.get(d)?.stepKwh ?? 0) >= 1000)
        warnings.push(`Incomer "${d}" counts in MWh: the steps are too coarse for a demand figure`);

    const calc = calcDemand(minutes, 1, setup, q.from.getTime(), q.to.getTime(), now.getTime());
    const iso = (ms: number) => new Date(ms).toISOString();
    return {
      siteId,
      from: q.from.toISOString(),
      to: q.to.toISOString(),
      setup,
      label,
      sources: {
        deviceIds: [...sources].sort(),
        excluded: [...excluded].map(([deviceId, supplyType]) => ({ deviceId, supplyType })),
        unmetered: [...unmetered].map(([nodeId, name]) => ({ nodeId, name })),
        noCounter: [...noCounter],
      },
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
