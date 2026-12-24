import { Injectable, NotFoundException } from '@nestjs/common';
import {
  AREA_DEMAND_COMBINE,
  counterKwhFactor,
  DEMAND_BUCKETS,
  DEMAND_CHECK_UNREADABLE_REASON,
  DEMAND_COUNTER_KEY,
  DEMAND_SETTLE_MIN,
  demandBuckets,
  demandIntervals,
  demandLabel,
  demandRetiredIds,
  demandText,
  incomerDeviceIds,
  intervalsInWindow,
  SITE_DEMAND_COMBINE,
  summarizeDemand,
  utilityIncomerDeviceIds,
  type DemandCalc,
  type DemandCombine,
  type DemandInterval,
  type DemandIntervalCounts,
  type DemandMinute,
  type DemandPeak,
  type DemandPeakDto,
  type DemandResult,
  type DemandScope,
  type DemandSetup,
  type DemandWindow,
  type HierarchyNode,
} from '@qtech-ems/contracts';
import { HierarchyRepository } from '../app-db/app.repositories';
import { parseIsoInstant, QueryReader } from '../common/query-reader';
import { HistoryRepository, type TagInfo } from '../history/history.repository';
import { SettingsService } from '../settings/settings.service';

const DAY_MS = 86_400_000;
/** 13 months: what the cost screens ask for. */
const MAX_RANGE_MS = 400 * DAY_MS;
/** The series is one point per interval (per minute when sliding), so it is kept to a month. */
const MAX_SERIES_MS = 32 * DAY_MS;
const MAX_BUCKETS = 1000;
/** Long ranges are read in pieces of a month, one after the other (the API pool is small). */
const CHUNK_MS = 31 * DAY_MS;

export interface DemandQuery {
  siteId?: string;
  from: Date;
  to: Date;
  /** Default: the site. */
  scope?: DemandScope;
  /** Peaks of these windows too (`buckets` of the result), from the same read. */
  windows?: DemandWindow[];
  /** Also return every interval of [from, to). */
  series?: boolean;
}

export function parseDemandQuery(q: Record<string, unknown>): DemandQuery {
  const r = new QueryReader(q);
  const siteId = r.id('siteId', false);
  const nodeId = r.id('nodeId', false);
  const deviceId = r.id('deviceId', false);
  const from = r.instant('from', true);
  const to = r.instant('to', true);
  const by = r.oneOf('by', DEMAND_BUCKETS, false);
  const series = r.oneOf('series', ['true', 'false'] as const, false) === 'true';
  if (nodeId !== undefined && deviceId !== undefined) r.fail('give nodeId or deviceId, not both');
  if (by !== undefined && q.cuts !== undefined) r.fail('give by or cuts, not both');
  r.range(from, to, series ? MAX_SERIES_MS : MAX_RANGE_MS, series ? '32 days' : '400 days');
  let windows: DemandWindow[] | undefined;
  if (r.ok && q.cuts !== undefined) windows = parseCuts(r, q.cuts, from!, to!);
  if (r.ok && by !== undefined) windows = demandBuckets(by, from!.getTime(), to!.getTime());
  if (windows && windows.length > MAX_BUCKETS)
    r.fail(`at most ${MAX_BUCKETS} buckets can be asked for`);
  r.done();
  const scope: DemandScope =
    deviceId !== undefined
      ? { kind: 'meter', deviceId }
      : nodeId !== undefined
        ? { kind: 'node', nodeId }
        : { kind: 'site' };
  return { siteId, from: from!, to: to!, scope, windows, series };
}

/** `cuts`: comma-separated instants inside [from, to], oldest first; each pair of neighbours is one window. */
function parseCuts(r: QueryReader, raw: unknown, from: Date, to: Date): DemandWindow[] {
  const at =
    typeof raw === 'string' ? raw.split(',').map((t) => parseIsoInstant(t)?.getTime()) : [];
  const ok =
    at.length >= 2 &&
    at.every(
      (t, i) =>
        t !== undefined && t >= from.getTime() && t <= to.getTime() && (i === 0 || t > at[i - 1]!),
    );
  if (!ok) {
    r.fail(
      'cuts must be at least two rising ISO 8601 instants between from and to, comma separated',
    );
    return [];
  }
  return at.slice(1).map((t, i) => ({ fromMs: at[i]!, toMs: t! }));
}

/** The meters of a scope in one window. */
interface Sources {
  deviceIds: string[];
  excluded: { deviceId: string; supplyType: string }[];
  combine: DemandCombine;
  /** The parts that are peaked on their own (see `summarizeDemand`). */
  groups: string[][];
}

const iso = (ms: number) => new Date(ms).toISOString();

const peakDto = (p: DemandPeak | null): DemandPeakDto | null =>
  p && {
    kw: p.kw,
    start: p.startMs === null ? null : iso(p.startMs),
    end: p.endMs === null ? null : iso(p.endMs),
  };

const counts = (c: DemandCalc): DemandIntervalCounts => ({
  total: c.total,
  measured: c.total - c.skipped - c.pending,
  skipped: c.skipped,
  pending: c.pending,
});

/**
 * The one demand figure (F-2): the energy of every finished interval of the meters of a scope (the site: the utility
 * incomers), summed minute by minute (A7), divided by the interval length. Every screen, report and alarm reads it from
 * here.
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
    const setup = await this.settings.demandSetup(siteId);
    const label = demandLabel(setup, 'Max demand');
    const nodes = (await this.hierarchy.getCurrent(siteId)).nodes;
    const devices = await this.history.listDevices();
    const scope = checkScope(q.scope ?? { kind: 'site' }, nodes, devices);

    const retirement = devices.map((d) => ({
      id: d.id,
      enabled: d.enabled,
      retiredAt: d.retired_at,
    }));
    const sourcesOf = (w: DemandWindow): Sources =>
      resolveSources(
        scope,
        nodes,
        demandRetiredIds(retirement, new Date(w.fromMs), new Date(w.toMs)),
      );
    const range: DemandWindow = { fromMs: q.from.getTime(), toMs: q.to.getTime() };
    const main = sourcesOf(range);
    const asked = [range, ...(q.windows ?? [])].map((w, i) => ({
      w,
      src: i === 0 ? main : sourcesOf(w),
    }));

    const tags = await this.history.findTags(
      [...new Set(asked.flatMap((a) => a.src.deviceIds))].map(
        (d) => [d, DEMAND_COUNTER_KEY] as const,
      ),
    );
    const counters = counterTags(tags);
    const intervals = await this.intervalsByGroup(asked, counters, setup, now);
    const calcOf = (a: (typeof asked)[number]): DemandCalc =>
      summarizeDemand(
        a.src.groups.map((g) => intervals.get(g.join(' '))!),
        a.w.fromMs,
        a.w.toMs,
      );

    const calc = calcOf(asked[0]!);
    const noCounter = main.deviceIds.filter((d) => !counters.has(d));
    const series = main.groups.length === 1 ? intervals.get(main.groups[0]!.join(' '))! : null;
    return {
      siteId,
      from: q.from.toISOString(),
      to: q.to.toISOString(),
      scope,
      combine: main.combine,
      setup,
      label,
      sources: { deviceIds: main.deviceIds, excluded: main.excluded, noCounter },
      intervals: counts(calc),
      peak: peakDto(calc.peak),
      lastFinished: calc.lastFinished && {
        kw: calc.lastFinished.kw,
        start: iso(calc.lastFinished.startMs),
        end: iso(calc.lastFinished.endMs),
      },
      ...(q.series
        ? {
            series:
              series &&
              intervalsInWindow(series, range.fromMs, range.toMs).map((i) => ({
                start: iso(i.startMs),
                end: iso(i.endMs),
                kw: i.kw,
                pending: i.pending,
              })),
          }
        : {}),
      ...(q.windows
        ? {
            buckets: asked.slice(1).map((a) => {
              const c = calcOf(a);
              return {
                from: iso(a.w.fromMs),
                to: iso(a.w.toMs),
                intervals: counts(c),
                peak: peakDto(c.peak),
              };
            }),
          }
        : {}),
      text: demandText(label, calc.peak?.kw ?? null, calc.skipped),
      // A5: the shipped templates carry no register for the meter's own demand interval, method or clock
      meterCheck: { status: 'not_comparable', reason: DEMAND_CHECK_UNREADABLE_REASON },
      warnings: warningsOf(scope, main, noCounter),
    };
  }

  /** The intervals of every group of meters, each read once over all the windows that use it. */
  private async intervalsByGroup(
    asked: { w: DemandWindow; src: Sources }[],
    counters: Map<string, { id: number; factor: number }>,
    setup: DemandSetup,
    now: Date,
  ): Promise<Map<string, DemandInterval[]>> {
    const spans = new Map<string, { group: string[]; fromMs: number; toMs: number }>();
    for (const { w, src } of asked) {
      for (const group of src.groups) {
        const key = group.join(' ');
        const s = spans.get(key);
        if (!s) spans.set(key, { group, ...w });
        else {
          s.fromMs = Math.min(s.fromMs, w.fromMs);
          s.toMs = Math.max(s.toMs, w.toMs);
        }
      }
    }
    const out = new Map<string, DemandInterval[]>();
    for (const [key, { group, fromMs, toMs }] of spans) {
      // one meter of the group without a counter: nothing can ever be measured, so nothing is read or waited for
      const usable = group.length > 0 && group.every((d) => counters.has(d));
      const minutes: DemandMinute[] = [];
      for (let s = fromMs; usable && s < toMs; s += CHUNK_MS) {
        const rows = await this.history.demandMinutes(
          group.map((d) => counters.get(d)!.id),
          group.map((d) => counters.get(d)!.factor),
          new Date(s),
          new Date(Math.min(s + CHUNK_MS, toMs)),
        );
        for (const r of rows)
          if (r.n_ok === group.length)
            minutes.push({ ms: r.ts.getTime(), kwh: r.kwh, nOk: r.n_ok });
      }
      out.set(
        key,
        demandIntervals(
          minutes,
          group.length,
          setup,
          fromMs,
          toMs,
          now.getTime(),
          usable ? DEMAND_SETTLE_MIN : 0,
        ),
      );
    }
    return out;
  }
}

/** The scope as asked, checked; the site node itself is the site. */
function checkScope(
  scope: DemandScope,
  nodes: readonly HierarchyNode[],
  devices: readonly { id: string }[],
): DemandScope {
  if (scope.kind === 'meter' && !devices.some((d) => d.id === scope.deviceId))
    throw new NotFoundException(`meter "${scope.deviceId}" not found`);
  if (scope.kind === 'node') {
    const node = nodes.find((n) => n.id === scope.nodeId);
    if (!node) throw new NotFoundException(`node "${scope.nodeId}" not found`);
    if (node.kind === 'site') return { kind: 'site' };
  }
  return scope;
}

function resolveSources(
  scope: DemandScope,
  nodes: readonly HierarchyNode[],
  retired: ReadonlySet<string>,
): Sources {
  if (scope.kind === 'site') {
    const { utility, excluded } = utilityIncomerDeviceIds(nodes, retired);
    return { deviceIds: utility, excluded, combine: SITE_DEMAND_COMBINE, groups: [utility] };
  }
  const deviceIds =
    scope.kind === 'meter' ? [scope.deviceId] : incomerDeviceIds(nodes, scope.nodeId, retired);
  const combine = deviceIds.length > 1 ? AREA_DEMAND_COMBINE : 'coincident';
  const groups = combine === 'coincident' ? [deviceIds] : deviceIds.map((d) => [d]);
  return { deviceIds, excluded: [], combine, groups };
}

/** The usable kWh counter of each meter. */
function counterTags(tags: readonly TagInfo[]): Map<string, { id: number; factor: number }> {
  const out = new Map<string, { id: number; factor: number }>();
  for (const t of tags) {
    const factor = t.is_counter ? counterKwhFactor(t.unit) : null;
    if (factor !== null) out.set(t.device_id, { id: t.id, factor });
  }
  return out;
}

function warningsOf(scope: DemandScope, src: Sources, noCounter: string[]): string[] {
  const what = scope.kind === 'site' ? 'Incomer' : 'Meter';
  const out = src.excluded.map(
    (e) => `Incomer "${e.deviceId}" is on a ${e.supplyType} supply: not counted for billing demand`,
  );
  if (src.deviceIds.length === 0)
    out.push(
      scope.kind === 'site'
        ? 'No utility incomer meter found in the hierarchy'
        : 'No meter found at or below this node',
    );
  for (const d of noCounter)
    out.push(
      `${what} "${d}" has no usable "${DEMAND_COUNTER_KEY}" kWh counter: its intervals are not measured`,
    );
  if (src.combine === 'sum_of_meter_peaks')
    out.push("Demand of several meters here is the sum of each meter's own peak (upper bound)");
  return out;
}
