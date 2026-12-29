import { Injectable, NotFoundException } from '@nestjs/common';
import {
  counterKwhFactor,
  DEMAND_BUCKETS,
  DEMAND_CHECK_UNREADABLE_REASON,
  DEMAND_COUNTER_KEY,
  demandBlocksBetween,
  demandBlocksBetweenText,
  demandBuckets,
  demandIntervals,
  demandLabel,
  demandLeadMs,
  inPlaceGap,
  metersBefore,
  nodesAt,
  successorsAsTotals,
  placeCuts,
  placeSegments,
  retiredIdsForWindow,
  retirementCutAt,
  demandText,
  intervalsInWindow,
  summarizeDemand,
  utilityIncomerDeviceIds,
  type DemandSources,
  type DemandCalc,
  type DemandInterval,
  type DemandIntervalCounts,
  type DemandMinute,
  type DemandPeakDto,
  type DemandResult,
  type DemandScope,
  type DemandWindow,
  type HierarchyNode,
} from '@qtech-ems/contracts';
import { HierarchyRepository } from '../app-db/app.repositories';
import { MeterReplacementRepository } from '../app-db/meter-replacement.repositories';
import { parseIsoInstant, QueryReader } from '../common/query-reader';
import { currentQuerySignal, withQuerySignal } from '../db/query-cancel';
import { HistoryRepository, type TagInfo } from '../history/history.repository';
import { SettingsService } from '../settings/settings.service';
import { FairLimiter } from './fair-limiter';

const DAY_MS = 86_400_000;
/** 13 months: what the cost screens ask for. */
const MAX_RANGE_MS = 400 * DAY_MS;
/** The series is one point per interval (per minute when sliding), so it is kept to a month. */
const MAX_SERIES_MS = 32 * DAY_MS;
const MAX_BUCKETS = 1000;
/** Long ranges are read in pieces of a month, so that no statement comes near the 10 s limit. */
const CHUNK_MS = 31 * DAY_MS;
/**
 * Month reads running at once, over ALL demand requests together. The API pool has 5 connections, so two always stay
 * free for other requests.
 */
const CHUNKS_AT_ONCE = 3;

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

const iso = (ms: number) => new Date(ms).toISOString();

const peakDto = (p: DemandInterval | null): DemandPeakDto | null =>
  p && { kw: p.kw!, start: iso(p.startMs), end: iso(p.endMs) };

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
  private readonly reading = new FairLimiter(CHUNKS_AT_ONCE);

  constructor(
    private readonly hierarchy: HierarchyRepository,
    private readonly history: HistoryRepository,
    private readonly settings: SettingsService,
    private readonly replacements: MeterReplacementRepository,
  ) {}

  /** `signal`: the caller went away; its month reads leave the queue. */
  async demand(
    q: DemandQuery,
    now: Date = new Date(),
    signal: AbortSignal | undefined = currentQuerySignal(),
  ): Promise<DemandResult> {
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
    const devices = (await this.history.listDevices()).map((d) => ({
      id: d.id,
      enabled: d.enabled,
      retiredAt: d.retired_at,
    }));
    const own =
      q.scope?.kind === 'meter' || q.scope?.kind === 'node'
        ? new Set((await this.hierarchy.listSiteDevices(siteId)).map((d) => d.id))
        : new Set<string>();
    const scope = checkScope(q.scope ?? { kind: 'site' }, nodes, own);
    // replaced meters (F-11): which meter was at a place when. None, or no table, leaves everything
    // as it was
    const stored = await this.replacements.list(siteId);
    const links = stored === 'not_available' ? [] : stored.filter((l) => !l.undoneAt);
    // a successor beside the old meter's node holds its Total
    const off = new Set(devices.filter((d) => !d.enabled).map((d) => d.id));
    const tree = successorsAsTotals(nodes, links, off);
    const meters = new Map(devices.map((d) => [d.id, d]));
    // a meter asked for by id: an old one is only that meter, the newest one is its place with the
    // history
    const meterId = scope.kind === 'meter' ? scope.deviceId : null;
    const oldLink = links.find((l) => l.oldDeviceId === meterId);
    const newLink = links.find((l) => l.newDeviceId === meterId);
    const from = q.from.getTime();
    const to = q.to.getTime();

    // The meters that are expected change at a retirement date: each part of the read between two dates has its own
    // (a retired meter counts only before its date, OD-05 and answer 59).
    const readFrom = from - demandLeadMs(setup);
    const cuts = [
      ...devices.flatMap((d) => retirementCutAt(d, q.to)?.getTime() ?? []),
      ...placeCuts(links),
    ].filter((at) => at > readFrom && at < to);
    const edges = [readFrom, ...[...new Set(cuts)].sort((a, b) => a - b), to];
    const retiring = new Set(devices.filter((d) => !d.enabled && d.retiredAt).map((d) => d.id));
    const cutParts = edges.slice(1).map((end, i) => {
      const start = edges[i]!;
      const retired = retiredIdsForWindow(devices, start, end);
      if (meterId !== null && (oldLink || newLink)) {
        const there = placeSegments(meterId, links, meters, start, end)[0]?.deviceId;
        // between two meters of the place: still expected, and nothing is read
        const gap = there === undefined && !oldLink && inPlaceGap(meterId, links, start);
        const utility = there !== undefined ? [there] : [];
        return { start, end, gap, src: { utility, excluded: [], unmetered: [], mixed: [] } };
      }
      const at = nodesAt(tree, links, meters, start, end);
      for (const d of [...at.standing, ...at.gaps]) retired.delete(d);
      // a meter standing in for a later one is no "retiring" total: a total retired beside the
      // place keeps its turn
      const leaving = new Set([...retiring].filter((d) => !at.standing.includes(d)));
      const src = sourcesOf(scope, at.nodes, retired, leaving);
      // a place between two meters is expected (the part is not measured), but its newest meter is
      // not listed
      const gap = src.utility.some((d) => at.gaps.includes(d));
      const there = (d: string) => !at.gaps.includes(d);
      return {
        start,
        end,
        gap,
        src: {
          ...src,
          utility: src.utility.filter(there),
          excluded: src.excluded.filter((e) => there(e.deviceId)),
          mixed: src.mixed.filter((m) => there(m.deviceId)),
        },
      };
    });

    // a link of a meter outside the scope cuts nothing: neighbouring parts with the same meters are
    // read as one
    const parts = links.length === 0 ? cutParts : joinParts(cutParts);

    // every meter the scope has ever expected, also one retired before the range: see the first reading below
    const ever = [
      ...new Set([
        ...sourcesOf(scope, tree, new Set(), retiring).utility,
        ...parts.flatMap((p) => p.src.utility),
      ]),
    ];
    // the meters that were at these places before, for the first reading (an old meter asked for
    // alone has none)
    const before = meterId !== null && oldLink ? [] : ever.flatMap((d) => metersBefore(d, links));
    const tags = await this.history.findTags(
      [...new Set([...ever, ...before])].map((d) => [d, DEMAND_COUNTER_KEY] as const),
    );
    const counters = counterTags(tags);
    const reads: (() => Promise<void>)[] = [];
    // two arrays per month, not an object per minute: requests that wait their turn hold little memory
    const found: { ms: Float64Array; kwh: Float64Array }[] = [];
    /** Parts in which nothing can ever be measured: their intervals are never waited for. */
    const dead: { start: number; end: number }[] = [];
    for (const { start, end, src, gap } of parts) {
      // no partial sum: a place without a Total, or a meter without a counter, leaves the part not measured
      const usable =
        !gap &&
        src.utility.length > 0 &&
        src.unmetered.length === 0 &&
        src.utility.every((d) => counters.has(d));
      if (!usable) {
        dead.push({ start, end });
        continue;
      }
      for (let s = start; s < end; s += CHUNK_MS) {
        const at = found.push({ ms: new Float64Array(0), kwh: new Float64Array(0) }) - 1;
        const read = async () => {
          const rows = (
            await this.history.demandMinutes(
              src.utility.map((d) => counters.get(d)!.id),
              src.utility.map((d) => counters.get(d)!.factor),
              new Date(s),
              new Date(Math.min(s + CHUNK_MS, end)),
            )
          ).filter((r) => r.n_ok === src.utility.length);
          found[at] = {
            ms: Float64Array.from(rows, (r) => r.ms),
            kwh: Float64Array.from(rows, (r) => r.kwh),
          };
        };
        reads.push(signal ? () => withQuerySignal(signal, read) : read);
      }
    }
    await this.reading.run(reads, signal);
    const minutes: DemandMinute[] = [];
    for (const f of found)
      for (let i = 0; i < f.ms.length; i++) minutes.push({ ms: f.ms[i]!, kwh: f.kwh[i]!, nOk: 1 });

    // Demand starts where the data starts (answer A9, from the install date; reading it as below is
    // a provisional suggestion): time before the first good kWh reading of the oldest meter is not
    // "not measured". The enabled date does not count, unlike data health (D1). A retired meter
    // asked for alone ends at its retirement date. Of a place it is the oldest meter that says
    // since when: what a later meter read before it took over (on a bench, or beside the old one)
    // is not part of the place.
    const all = [...new Set([...ever, ...before])];
    const oldest = all.filter(
      (d) => !links.some((l) => l.newDeviceId === d && all.includes(l.oldDeviceId)),
    );
    const counted = oldest.flatMap((d) => counters.get(d)?.id ?? []);
    // a reading a meter made after it left its place says nothing about the place
    const leftAt = (d: string) => {
      const link = links.find((l) => l.oldDeviceId === d);
      return link ? new Date(link.oldEndAt).getTime() : Infinity;
    };
    const firstOf = async (ids: number[], before = Infinity) => {
      const first = await this.history.firstCounterReading(ids);
      return first && first.getTime() < before
        ? Math.floor(first.getTime() / 60_000) * 60_000
        : null;
    };
    // the meters still at their place are asked together, one that left on its own
    const firsts = [
      await firstOf(
        oldest.filter((d) => leftAt(d) === Infinity).flatMap((d) => counters.get(d)?.id ?? []),
      ),
    ];
    for (const d of oldest) {
      const id = counters.get(d)?.id;
      if (id !== undefined && leftAt(d) !== Infinity) firsts.push(await firstOf([id], leftAt(d)));
    }
    const known = firsts.filter((f) => f !== null);
    const first = known.length > 0 ? Math.min(...known) : null;
    let firstMs = first ?? (counted.length === 0 ? -Infinity : Infinity);
    // an old meter that never read anything at its place must not take the demand of its place with
    // it: then each later meter says it, from its first reading, but not before it took over
    if (first === null) {
      const later: number[] = [];
      for (const l of links) {
        const id = counters.get(l.newDeviceId)?.id;
        if (id === undefined || !all.includes(l.newDeviceId) || !all.includes(l.oldDeviceId))
          continue;
        const own = await firstOf([id], leftAt(l.newDeviceId));
        if (own !== null) later.push(Math.max(own, new Date(l.newStartAt).getTime()));
      }
      if (later.length > 0) firstMs = Math.min(...later);
    }
    // an old meter alone counts from when it took over (if it did) to when its link ends it
    if (oldLink && newLink) firstMs = Math.max(firstMs, new Date(newLink.newStartAt).getTime());
    const lastMs = oldLink
      ? new Date(oldLink.oldEndAt).getTime()
      : scope.kind === 'meter'
        ? (devices
            .filter((d) => d.id === scope.deviceId)
            .flatMap((d) => retirementCutAt(d, q.to)?.getTime() ?? [])[0] ?? Infinity)
        : Infinity;
    const intervals = demandIntervals(minutes, 1, setup, from, to, now.getTime()).filter(
      (i) => i.startMs >= firstMs && i.endMs <= lastMs,
    );
    for (const i of intervals)
      if (i.pending && dead.some((d) => i.startMs < d.end && i.endMs > d.start)) i.pending = false;

    // what is reported is what the asked range itself uses, not the minutes read before it
    const inRange = parts.filter((p) => p.end > from);
    const sources = collectSources(inRange.map((p) => p.src));
    const noCounter = sources.deviceIds.filter((d) => !counters.has(d));
    const calc = summarizeDemand(intervals, setup.method, from, to);
    const warnings = warningsOf(
      scope,
      sources,
      noCounter,
      counters,
      inRange.every((p) => p.gap),
    );
    if (firstMs === Infinity) warnings.push('No reading has been received yet');
    const between = demandBlocksBetween(
      setup,
      q.windows ?? [],
      firstMs,
      Math.min(now.getTime(), lastMs),
    );
    if (between > 0) warnings.push(demandBlocksBetweenText(between));
    return {
      siteId,
      from: q.from.toISOString(),
      to: q.to.toISOString(),
      scope,
      setup,
      label,
      countsFrom: Number.isFinite(firstMs) ? iso(firstMs) : null,
      sources: {
        deviceIds: sources.deviceIds,
        excluded: sources.excluded,
        unmetered: sources.unmetered,
        noCounter,
      },
      intervals: counts(calc),
      peak: peakDto(calc.peak),
      lastFinished: calc.lastFinished && {
        kw: calc.lastFinished.kw,
        start: iso(calc.lastFinished.startMs),
        end: iso(calc.lastFinished.endMs),
      },
      ...(q.series
        ? {
            series: intervalsInWindow(intervals, setup.method, from, to).map((i) => ({
              start: iso(i.startMs),
              end: iso(i.endMs),
              kw: i.kw,
              pending: i.pending,
            })),
          }
        : {}),
      ...(q.windows
        ? {
            buckets: q.windows.map((w) => {
              const c = summarizeDemand(intervals, setup.method, w.fromMs, w.toMs);
              return {
                from: iso(w.fromMs),
                to: iso(w.toMs),
                intervals: counts(c),
                peak: peakDto(c.peak),
              };
            }),
          }
        : {}),
      text: demandText(label, calc.peak?.kw ?? null, calc.skipped),
      // A5: the shipped templates carry no register for the meter's own demand interval, method or clock
      meterCheck: { status: 'not_comparable', reason: DEMAND_CHECK_UNREADABLE_REASON },
      warnings,
    };
  }
}

interface Part {
  start: number;
  end: number;
  gap: boolean;
  src: DemandSources;
}

function joinParts(parts: readonly Part[]): Part[] {
  const out: Part[] = [];
  let last = '';
  for (const p of parts) {
    const same = JSON.stringify([p.gap, p.src]);
    if (same === last) out.at(-1)!.end = p.end;
    else out.push({ ...p });
    last = same;
  }
  return out;
}

/** The scope as asked, checked; the site node itself is the site. */
function checkScope(
  scope: DemandScope,
  nodes: readonly HierarchyNode[],
  own: ReadonlySet<string>,
): DemandScope {
  if (scope.kind === 'meter' && !own.has(scope.deviceId))
    throw new NotFoundException(`meter "${scope.deviceId}" not found`);
  if (scope.kind === 'node') {
    const node = nodes.find((n) => n.id === scope.nodeId);
    if (!node) throw new NotFoundException(`node "${scope.nodeId}" not found`);
    if (node.kind === 'site') return { kind: 'site' };
    if (node.kind === 'meter' && node.deviceId) {
      if (!own.has(node.deviceId))
        throw new NotFoundException(`meter "${node.deviceId}" not found`);
      return { kind: 'meter', deviceId: node.deviceId };
    }
  }
  return scope;
}

/** The meters a scope expects while `retired` are out of service. */
function sourcesOf(
  scope: DemandScope,
  nodes: readonly HierarchyNode[],
  retired: ReadonlySet<string>,
  retiring: ReadonlySet<string>,
): DemandSources {
  if (scope.kind === 'meter') {
    const utility = retired.has(scope.deviceId) ? [] : [scope.deviceId];
    return { utility, excluded: [], unmetered: [], mixed: [] };
  }
  const startId = scope.kind === 'node' ? scope.nodeId : undefined;
  return utilityIncomerDeviceIds(nodes, retired, retiring, startId);
}

interface UsedSources {
  deviceIds: string[];
  excluded: { deviceId: string; supplyType: string }[];
  mixed: { deviceId: string; supplyType: string }[];
  unmetered: { nodeId: string; name: string }[];
  /** Places that lack a Total meter in only part of the range. */
  partly: Set<string>;
}

function collectSources(parts: readonly DemandSources[]): UsedSources {
  const unique = <T>(list: T[], key: (x: T) => string): T[] => [
    ...new Map(list.map((x) => [key(x), x])).values(),
  ];
  const unmetered = unique(
    parts.flatMap((p) => p.unmetered),
    (u) => u.nodeId,
  );
  return {
    deviceIds: [...new Set(parts.flatMap((p) => p.utility))].sort(),
    excluded: unique(
      parts.flatMap((p) => p.excluded),
      (e) => e.deviceId,
    ),
    mixed: unique(
      parts.flatMap((p) => p.mixed),
      (m) => m.deviceId,
    ),
    unmetered,
    partly: new Set(
      unmetered
        .filter((u) => !parts.every((p) => p.unmetered.some((x) => x.nodeId === u.nodeId)))
        .map((u) => u.nodeId),
    ),
  };
}

interface Counter {
  id: number;
  /** Saved value to kWh. */
  factor: number;
  /** The meter's own counting step in kWh. */
  stepKwh: number;
}

/** The usable kWh counter of each meter. */
function counterTags(tags: readonly TagInfo[]): Map<string, Counter> {
  const out = new Map<string, Counter>();
  for (const t of tags) {
    const factor = t.is_counter ? counterKwhFactor(t.unit) : null;
    // readings are saved in `unit`; the meter's own step is that unit times counter_factor (a MWh meter: Wh, 1000000)
    if (factor !== null)
      out.set(t.device_id, {
        id: t.id,
        factor,
        stepKwh: factor * Number(t.counter_factor ?? 1),
      });
  }
  return out;
}

function warningsOf(
  scope: DemandScope,
  src: UsedSources,
  noCounter: string[],
  counters: Map<string, Counter>,
  /** A place of the scope is between two meters all through the range: no meter listed is then no fault of the setup. */
  between: boolean,
): string[] {
  const what = scope.kind === 'site' ? 'Incomer' : 'Meter';
  const out: string[] = [];
  for (const e of src.excluded)
    out.push(
      `Incomer "${e.deviceId}" is on a ${e.supplyType} supply: not counted for billing demand`,
    );
  for (const m of src.mixed)
    out.push(
      `Total meter "${m.deviceId}" sits above a ${m.supplyType} supply: the figure may include ${m.supplyType} energy`,
    );
  for (const u of src.unmetered)
    out.push(
      src.partly.has(u.nodeId)
        ? `"${u.name}" has meters but no Total meter for part of the period: no demand figure for the time without a Total meter`
        : `"${u.name}" has meters but no Total meter: no demand figure is given (feeders never equal the bill)`,
    );
  if (src.deviceIds.length === 0 && src.unmetered.length === 0 && !between)
    out.push(
      scope.kind === 'site'
        ? 'No utility incomer meter found in the hierarchy'
        : 'No meter found for this demand figure',
    );
  for (const d of noCounter)
    out.push(
      `${what} "${d}" has no usable "${DEMAND_COUNTER_KEY}" kWh counter: its intervals are not measured`,
    );
  for (const d of src.deviceIds)
    if ((counters.get(d)?.stepKwh ?? 0) >= 1000)
      out.push(`${what} "${d}" counts in MWh: the steps are too coarse for a demand figure`);
  return out;
}
