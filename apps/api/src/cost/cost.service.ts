import { Injectable } from '@nestjs/common';
import {
  buildCoverage,
  COVERAGE_MISSING_BELOW,
  coverageNote,
  isIncomplete,
  coverageShare,
  CostQuerySchema,
  isTariffConfigured,
  periodNeedsSubHourData,
  retiredForWindow,
  TariffDocSchema,
  unallocatedNote,
  windowOnProductionDay,
  DEMAND_REGISTER_KEYS,
  type CostResponse,
  type PeriodCut,
  type MissingReason,
  type TariffDoc,
  type TariffSlice,
} from '@qtech-ems/contracts';
import { BadRequestException, GoneException, NotFoundException, Optional } from '@nestjs/common';
import { MeterReplacementRepository } from '../app-db/meter-replacement.repositories';
import { HistoryRepository } from '../history/history.repository';
import {
  placeEnd,
  placeLinks,
  placeRetired,
  placeSpareWarnings,
  placeStarts,
} from '../history/place-energy';
import { AuditService } from '../auth/audit.service';
import type { AuthedRequest } from '../auth/auth.guard';
import { QueryReader } from '../common/query-reader';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { setupReasonOfError, setupReasonOfWarnings } from '../hierarchy/coverage-reasons';
import { NodeEnergyService } from '../hierarchy/node-energy.service';
import { ProductionCalendarService } from '../production-calendar/production-calendar.service';
import { hourChunks } from './cost.chunks';
import { StatsService } from '../history/stats.service';
import { mapLimit } from '../history/trends-batch.service';
import { SystemSettingsService } from '../settings/system-settings.service';
import { TariffVersionsService } from './tariff-versions.service';
import { computeCost, monthSegments, type CostHour, type MonthPeaks } from './cost.calc';
import { resolveCostDevices } from './cost.sources';

export const COST_ENERGY_TAG = 'e_act_del';
export const ONE_STEP_SAVE_GONE =
  'This page is out of date: reload it. Rates are now saved with a start date, by an administrator, in Setup > Tariff.';
const HOUR_MS = 3_600_000;

/** The part of an hour bucket the cost cares about (the fields of an energy bucket it reads). */
export interface CostBucketInfo {
  ts: string;
  nGap: number;
  nReset: number;
  minutes: number;
  expectedMinutes: number;
  complete: boolean;
}

/**
 * Whether an hour bucket belongs to the cost and whether its data is complete.
 *
 * The cost counts the whole hours whose start lies in [ceil(from), to) (see `energyIn` in cost.calc.ts).
 * The energy SQL also returns the hour that holds `from` and clips its expected minutes to the window, so
 * for a window that starts off the hour that bucket is never counted and would always look incomplete:
 * it is skipped here. The hour that holds `to` is counted whole, but its expected minutes are clipped to
 * `to`, so its completeness is judged against the whole hour instead. An hour still in progress at `now` is
 * counted but never flagged.
 */
export function costBucketState(
  b: CostBucketInfo,
  from: number,
  to: number,
  now: number = Date.now(),
  /** The meter's retirement date, when it falls inside the window: the hour that holds it ends there. */
  until: number = Infinity,
): { counted: boolean; complete: boolean } {
  const t = Date.parse(b.ts);
  if (t < Math.ceil(from / HOUR_MS) * HOUR_MS || t >= to) return { counted: false, complete: true };
  // the hour in progress is still being written (the minute data lags a few minutes): counted, never flagged,
  // as `hoursIn` in cost.calc.ts does not call it missing either
  if (t + HOUR_MS > now) return { counted: true, complete: true };
  if (t + HOUR_MS <= to) return { counted: true, complete: b.complete };
  const expected = Math.max(
    0,
    Math.min(60, Math.floor((Math.min(now, until + 59_999) - t) / 60_000)),
  );
  return {
    counted: true,
    complete: b.nGap === 0 && b.nReset === 0 && b.minutes >= expected,
  };
}
/** Demand keys in order of preference (meter demand register, its peak register, instantaneous power). */
export const COST_DEMAND_KEYS = DEMAND_REGISTER_KEYS;
const MAX_NODES = 50;
/** Warnings that would contradict "not counted after the retirement date" (no energy or demand is expected then). */
/** The coverage note (OD-11) would say "0 of 1 meter" for a meter that is out of scope. */
const PARTIAL_PREFIX = 'The total is partial:';
const AFTER_DATE_QUIET = new Set([
  'No energy data for the selected meters in this period',
  'Energy data is incomplete for part of the period',
  'No demand reading for part of the period; MDI charge incomplete',
]);
/** 13 months. */
export const COST_MAX_SPAN_MS = 400 * 86_400_000;
const COST_CONCURRENCY = 4;

export interface CostQueryParsed {
  nodeIds: string[];
  from: Date;
  to: Date;
  grain: 'day' | 'month' | 'total';
}

export function parseCostQuery(q: Record<string, unknown>): CostQueryParsed {
  const r = new QueryReader(q);
  const nodeIds = r.idList('nodeIds', MAX_NODES, false);
  const from = r.instant('from', true);
  const to = r.instant('to', true);
  r.range(from, to, COST_MAX_SPAN_MS, '13 months');
  const grainRaw = q.grain === undefined || q.grain === '' ? 'total' : q.grain;
  const grain = CostQuerySchema.shape.grain.safeParse(grainRaw);
  if (!grain.success) r.fail('grain must be one of day, month, total');
  r.done();
  return { nodeIds, from: from!, to: to!, grain: grain.data! };
}

/** Demand value to kW. A tag without a unit is taken as kW. */
export function toKw(v: number, unit: string | null): number | null {
  switch (unit) {
    case null:
    case 'kW':
    case 'kw':
      return v;
    case 'W':
    case 'w':
      return v / 1000;
    case 'MW':
    case 'mw':
      return v * 1000;
    default:
      return null;
  }
}

/** These nodes with everything below them; none asked for = every node (undefined). */
export function nodesUnder(
  nodes: readonly { id: string; parentId: string | null }[],
  ids: readonly string[],
): Set<string> | undefined {
  if (ids.length === 0) return undefined;
  const out = new Set(ids);
  for (let grown = true; grown;) {
    grown = false;
    for (const n of nodes) {
      if (out.has(n.id) || n.parentId === null || !out.has(n.parentId)) continue;
      out.add(n.id);
      grown = true;
    }
  }
  return out;
}

/**
 * Peak kW of one meter from its stats: the first key in preference order that has a maximum and a
 * supported unit (an unsupported unit falls through to the next key).
 */
export function pickDemandKw(
  entries: readonly { key: string; unit: string | null; max: number | null }[],
  keys: readonly string[] = COST_DEMAND_KEYS,
): { kw: number | null; badUnits: string[] } {
  const badUnits: string[] = [];
  for (const k of keys) {
    const e = entries.find((x) => x.key === k);
    if (!e || e.max === null) continue;
    const kw = toKw(e.max, e.unit);
    if (kw === null) {
      badUnits.push(`${k} in "${e.unit}"`);
      continue;
    }
    return { kw, badUnits };
  }
  return { kw: null, badUnits };
}

@Injectable()
export class CostService {
  constructor(
    private readonly settings: SystemSettingsService,
    private readonly hierarchy: HierarchyService,
    private readonly energy: NodeEnergyService,
    private readonly stats: StatsService,
    private readonly versions: TariffVersionsService,
    private readonly audit: AuditService,
    private readonly calendar: ProductionCalendarService,
    @Optional() private readonly replacements?: MeterReplacementRepository,
    @Optional() private readonly history?: HistoryRepository,
  ) {}

  /** The tariff in force now (the newest version that has started). */
  getTariff(): Promise<TariffDoc> {
    return this.versions.tariffAt();
  }

  /**
   * The old one-step save, SQL Server only (no versions there). PostgreSQL answers 410: rates are saved as versions
   * with a start date, by an administrator (owner answers 148, 153). Validate (400 with the zod path), then store
   * and audit `tariff_update` with the old and new rates.
   */
  async setTariff(body: unknown, req: AuthedRequest): Promise<TariffDoc> {
    if (this.versions.supported) throw new GoneException(ONE_STEP_SAVE_GONE);
    const parsed = TariffDocSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
      );
    }
    const before = await this.settings.get('tariff_doc');
    const stored = await this.settings.set('tariff_doc', parsed.data, req, null);
    await this.audit.record(req, {
      action: 'tariff_update',
      targetType: 'system_setting',
      targetId: 'tariff_doc',
      detail: { before, after: stored },
    });
    return stored;
  }

  async cost(q: CostQueryParsed): Promise<CostResponse> {
    const [response] = await this.costWith(q, [await this.versions.slices()]);
    return response!;
  }

  /**
   * The cost of one period under each of several sets of versions, from one read of the readings (the tariff change
   * preview prices a month with the old and with the new versions).
   */
  async costWith(q: CostQueryParsed, sets: TariffSlice[][]): Promise<CostResponse[]> {
    const from = q.from.getTime();
    const to = q.to.getTime();
    // the versions that price part of the period (the first one when the period is before every start)
    const usedOf = sets.map((versions) =>
      versions.filter(
        (v, k) => v.from < to && (k + 1 >= versions.length || versions[k + 1]!.from > from),
      ),
    );
    const used = usedOf.flat();
    if (!used.some((v) => isTariffConfigured(v.tariff))) {
      return sets.map((versions, i) =>
        computeCost({
          tariff: (usedOf[i]![0] ?? versions[0]!).tariff,
          versions,
          from,
          to,
          grain: q.grain,
          hours: [],
          hasEnergy: false,
          peaks: new Map(),
        }),
      );
    }

    const warnings: string[] = [];
    const siteId = await this.hierarchy.resolveSite(undefined);
    const state = await this.hierarchy.get(siteId);
    if (q.nodeIds.length > 0) {
      const missing = q.nodeIds.find((id) => !state.nodes.some((n) => n.id === id));
      if (missing) throw new NotFoundException(`node "${missing}" not found`);
    }
    // OD-05 (C-4): a retired meter counts for time before its retirement date; only one that counts for no part of
    // the window is treated as retired here. The energy read stops at the date (history repository).
    // replaced meters (F-11, R5-4): a place counts once, each of its meters only for its own time there, as on the
    // energy screens. `endOf` is up to when a meter is judged: an old meter's end at its place, else its retirement date
    const links = this.history ? await placeLinks(this.replacements) : [];
    const endOf = new Map(
      state.retired.flatMap((r) => (r.retiredAt ? [[r.id, Date.parse(r.retiredAt)]] : [])),
    );
    let retiredNow: { id: string }[] = state.retired.filter((r) =>
      retiredForWindow(r, q.from, q.to),
    );
    if (links.length > 0) {
      for (const l of links)
        endOf.set(l.oldDeviceId, placeEnd(l.oldDeviceId, links, null, true)!.getTime());
      const devices = await this.history!.listDevices();
      // a replaced meter used again elsewhere: said, as on the energy screens
      warnings.push(
        ...placeSpareWarnings(
          links,
          devices,
          state.nodes,
          q.from,
          q.to,
          nodesUnder(state.nodes, q.nodeIds),
        ),
      );
      const adjusted = placeRetired(
        new Set(retiredNow.map((r) => r.id)),
        links,
        devices,
        state.nodes,
        q.from,
        q.to,
      );
      retiredNow = [...adjusted].map((id) => ({ id }));
    }
    const sel = resolveCostDevices(state.nodes, retiredNow, q.nodeIds);
    if (sel.droppedIds.length > 0) {
      warnings.push(
        `Nodes ${sel.droppedIds.join(', ')} are already measured by another selected node or total meter and were not added again`,
      );
    }
    // Every selected meter was retired before this period starts (a dated retirement): its own view is out of scope
    // for the whole period, so it is reported as not counted, with no "no data" or "incomplete" warnings.
    const afterDate =
      sel.deviceIds.length > 0 &&
      sel.deviceIds.every((d) => (endOf.get(d) ?? Infinity) <= q.from.getTime());
    warnings.push(
      ...(afterDate
        ? sel.warnings.map((w) =>
            w.replace(
              /^(meter .+) is retired; showing its own cost$/,
              '$1 is retired and was not counted',
            ),
          )
        : sel.warnings),
    );
    if (sel.deviceIds.length === 0) warnings.push('The selection has no active meter');

    const { hours, hasEnergy, incomplete, withData, shares, setup } = await this.hourlyEnergy(
      sel.deviceIds,
      q.from,
      q.to,
      warnings,
      endOf,
      links.length > 0,
    );
    if (incomplete) warnings.push('Energy data is incomplete for part of the period');
    // B-2, F-10: name the meters that have no energy, or under 90% of the period, with the short reason, next to the
    // total (the cost itself is unchanged): a cost built on partial data says so (owner answers 28, 200)
    // one share and one reason per meter over the whole period (the 62-day chunks are added up first), measured from
    // the same start as data health (#286)
    const starts =
      links.length > 0
        ? await placeStarts(this.history!, links, sel.deviceIds, q.to)
        : await this.energy.startsFor(sel.deviceIds, q.to);
    const shareOf = new Map<string, number>();
    for (const id of sel.deviceIds) {
      // whole hours only, as the cost counts them (see `energyIn`)
      // a meter retired inside the window is judged up to its retirement date (owner answer D4)
      const end = endOf.get(id);
      const until = end !== undefined && end < q.to.getTime() ? end : null;
      const pct = withData.has(id)
        ? coverageShare(shares.get(id) ?? [], {
            from: Math.ceil(from / HOUR_MS) * HOUR_MS,
            to: Math.floor(to / HOUR_MS) * HOUR_MS,
            now: Date.now(),
            start: starts.get(id) ?? null,
            until,
          })
        : null;
      if (pct !== null) shareOf.set(id, pct);
    }
    const lacking = sel.deviceIds.filter(
      (id) => !withData.has(id) || (shareOf.get(id) ?? 1) < COVERAGE_MISSING_BELOW,
    );
    const reasons = await this.energy.reasonsFor(lacking, { tagKey: COST_ENERGY_TAG, setup });
    const cov = buildCoverage(
      sel.deviceIds.map((id) => {
        const r = reasons.get(id) ?? null;
        return {
          name: state.nodes.find((n) => n.deviceId === id)?.name ?? id,
          hasData: withData.has(id),
          // a meter with some data is only "comm lost" when it is offline now; otherwise its share says it
          reason: withData.has(id) && r !== 'communication_lost' ? null : r,
          ...(shareOf.has(id) ? { pct: shareOf.get(id)! } : {}),
        };
      }),
    );
    // answers 19, 200: below 100% is already partial data and the cost says so. Such a meter (95% or more) is neither
    // missing nor "low", so it does not hide a loss (answer 18): `incomplete` below stays false for it
    const under = sel.deviceIds.filter((id) => (shareOf.get(id) ?? 1) < 1);
    const covNote =
      coverageNote(cov) ??
      coverageNote({
        expected: cov.expected,
        withData: cov.expected,
        missing: [],
        low: under.map((id) => ({
          name: state.nodes.find((n) => n.deviceId === id)?.name ?? id,
          reason: null,
          pct: shareOf.get(id)!,
        })),
      });
    if (covNote) warnings.push(`The total is partial: ${covNote}.`);
    // MDI needs no demand data when its rate is not set.
    const peaks: MonthPeaks = used.every((v) => v.tariff.mdiRatePerKw === null)
      ? new Map()
      : await this.monthPeaks(sel.deviceIds, from, to, warnings);
    const dayCut = q.grain === 'day' ? await this.productionCut(siteId, from, to) : {};
    return sets.map((versions, i) => {
      const cost = computeCost({
        tariff: (usedOf[i]![0] ?? versions[0]!).tariff,
        versions,
        from,
        to,
        grain: q.grain,
        hours,
        hasEnergy,
        peaks,
        warnings,
        meterCount: sel.deviceIds.length,
        ...dayCut,
      });
      return afterDate
        ? {
            ...cost,
            warnings: cost.warnings.filter(
              (w) => !AFTER_DATE_QUIET.has(w) && !w.startsWith(PARTIAL_PREFIX),
            ),
          }
        : { ...cost, ...(isIncomplete(cov) ? { incomplete: true } : {}) };
    });
  }

  /**
   * The site calendar when the asked window is cut on the production day: its day buckets are production days
   * (owner answer C5). A midnight window (bills, reports) and a half-hour day start keep midnight buckets.
   */
  private async productionCut(
    siteId: string,
    from: number,
    to: number,
  ): Promise<{ cut?: PeriodCut }> {
    const cut: PeriodCut = await this.calendar.calendarOf(siteId);
    return windowOnProductionDay(cut, from, to) && !periodNeedsSubHourData(cut, from, to)
      ? { cut }
      : {};
  }

  /** Hourly kWh summed over the devices, in windows of at most 62 days (the hour-grain limit). */
  private async hourlyEnergy(
    deviceIds: string[],
    from: Date,
    to: Date,
    warnings: string[],
    /** retirement date by meter: the hour that holds it ends there */
    retiredAt: ReadonlyMap<string, number>,
    /** the site has replaced meters */
    replaced: boolean,
  ) {
    const tasks: { deviceId: string; s: number; e: number }[] = [];
    for (const deviceId of deviceIds) {
      for (const { s, e } of hourChunks(from.getTime(), to.getTime())) {
        tasks.push({ deviceId, s, e });
      }
    }
    const setup = new Map<string, MissingReason>();
    const results = await mapLimit(tasks, COST_CONCURRENCY, async (t) => {
      try {
        return await this.energy.nodeEnergy({
          tagKey: COST_ENERGY_TAG,
          from: new Date(t.s),
          to: new Date(t.e),
          grain: 'hour',
          deviceIds: [t.deviceId],
          places: true,
          lookups: false, // the buckets of every chunk are added first, then each meter is asked about once
        });
      } catch (err) {
        if (err instanceof NotFoundException || err instanceof BadRequestException) {
          // a setup failure says so (owner answer 22), taken from the message as the report ports do
          const why = setupReasonOfError(err.message);
          if (why) setup.set(t.deviceId, why);
          return `Meter "${t.deviceId}": ${err.message}`;
        }
        throw err;
      }
    });
    const sums = new Map<number, number>();
    const metersAt = new Map<number, number>();
    let hasEnergy = false;
    let incomplete = false;
    const failed = new Set<string>();
    const withData = new Set<string>();
    const shares = new Map<string, { ts: string; minutes: number; expectedMinutes: number }[]>();
    let unallocated = 0;
    results.forEach((r, idx) => {
      if (typeof r === 'string') {
        if (!failed.has(r)) warnings.push(r);
        failed.add(r);
        return;
      }
      // a place's line about a unit comes with every read of it: said once
      for (const w of r.warnings) if (!replaced || !warnings.includes(w)) warnings.push(w);
      if (!r.devices[0]) {
        const why = setupReasonOfWarnings(r.warnings);
        if (why) setup.set(tasks[idx]!.deviceId, why);
      }
      unallocated += r.devices[0]?.unallocated ?? 0;
      const dv = r.devices[0];
      for (const b of dv?.series ?? []) {
        const until = dv && retiredAt.get(dv.deviceId);
        const state = costBucketState(b, from.getTime(), to.getTime(), Date.now(), until);
        if (!state.counted) continue;
        if (dv) {
          const l = shares.get(dv.deviceId) ?? [];
          l.push({ ts: b.ts, minutes: b.minutes, expectedMinutes: b.expectedMinutes });
          shares.set(dv.deviceId, l);
        }
        if (b.energy !== null && r.devices[0]) withData.add(r.devices[0].deviceId);
        if (b.energy === null) {
          incomplete = true;
          continue;
        }
        const kwh = b.energyKwh ?? Number(b.energy);
        const t = Date.parse(b.ts);
        sums.set(t, (sums.get(t) ?? 0) + kwh);
        metersAt.set(t, (metersAt.get(t) ?? 0) + 1);
        hasEnergy = true;
        if (!state.complete) incomplete = true;
      }
    });
    // gaps over 7 days are in no hour, so they are never priced (owner answer 172): said next to the cost
    if (unallocated > 0) {
      warnings.push(`${unallocatedNote(unallocated, 'kWh')} (not priced)`);
    }
    const hours: CostHour[] = [...sums]
      .map(([t, kwh]) => ({ t, kwh, meters: metersAt.get(t) ?? 0 }))
      .sort((a, b) => a.t - b.t);
    return { hours, hasEnergy, incomplete, withData, shares, setup };
  }

  /**
   * Peak demand per month segment from StatsService. One meter: its peak. Several (a sum selection): the
   * sum of the meter peaks, an upper bound of the coincident peak, reported in a warning.
   */
  private async monthPeaks(
    deviceIds: string[],
    from: number,
    to: number,
    warnings: string[],
  ): Promise<MonthPeaks> {
    const peaks: MonthPeaks = new Map();
    if (deviceIds.length > 1) {
      warnings.push('MDI of a multi-meter selection is the sum of the meter peaks (upper bound)');
    }
    const tasks = monthSegments(from, to).flatMap((seg) => deviceIds.map((d) => ({ seg, d })));
    const results = await mapLimit(tasks, COST_CONCURRENCY, async ({ seg, d }) => {
      try {
        const st = await this.stats.stats(
          d,
          [...COST_DEMAND_KEYS],
          new Date(seg.s),
          new Date(seg.e),
        );
        return { seg, d, ...pickDemandKw(st.stats) };
      } catch (err) {
        if (!(err instanceof NotFoundException)) throw err;
        return { seg, d, kw: null, badUnits: [] as string[] };
      }
    });
    for (const seg of monthSegments(from, to)) peaks.set(seg.monthStart, null);
    const warned = new Set<string>();
    for (const r of results) {
      for (const u of r.badUnits) {
        const m = `Meter "${r.d}": demand ${u} is not W, kW or MW`;
        if (!warned.has(m)) warnings.push(m);
        warned.add(m);
      }
      if (r.kw !== null) peaks.set(r.seg.monthStart, (peaks.get(r.seg.monthStart) ?? 0) + r.kw);
    }
    return peaks;
  }
}
