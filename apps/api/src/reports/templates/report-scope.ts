import {
  bucketStarts,
  reportRollup,
  resolvePeriod,
  siteParts,
  startOfSiteDay,
  startOfSiteHour,
  startOfSiteMonth,
  toSiteIso,
  type HierarchyNode,
  type HierarchyRetiredDevice,
  type PeriodGrain,
  type ReportModel,
  type ReportParams,
} from '@qtech-ems/contracts';
import { resolveCostDevices } from '../../cost/cost.sources';
import {
  ReportError,
  throwIfAborted,
  type ReportPorts,
  type ReportRequester,
} from '../report.model';

export { ReportError };
export type { ReportRequester };

/** A device of the site, placed in the hierarchy or not. `enabled: false` is a retired meter. */
export interface DeviceRef {
  id: string;
  name: string;
  enabled: boolean;
}

/** The hierarchy of one site as a template needs it (B5.4e wires it from `HierarchyService` and the device list). */
export interface HierarchySnapshot {
  siteId: string;
  siteName: string;
  nodes: HierarchyNode[];
  retired: HierarchyRetiredDevice[];
  /** Every device of the site, retired and unplaced ones included. */
  devices: DeviceRef[];
}

export interface ScopePorts extends ReportPorts {
  hierarchy(siteId: string | undefined, signal: AbortSignal): Promise<HierarchySnapshot>;
}

const abortError = (signal: AbortSignal): Error => {
  try {
    throwIfAborted(signal);
  } catch (e) {
    return e as Error;
  }
  return new ReportError('The report was stopped.');
};

/**
 * Runs one query so the report stops at once when the run is aborted, even if the port cannot cancel its own
 * work. The port still receives the signal (cancel the DB call); this only guarantees a prompt rejection.
 */
export function abortable<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  throwIfAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve()
      .then(run)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

// ---------------------------------------------------------------------------------------------- formatting

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number): string => String(n).padStart(2, '0');

export const round = (n: number, dp: number): number => {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
};

/** "09 Dec 2026" in site time. */
export function siteDateText(ms: number): string {
  const p = siteParts(ms);
  return `${p2(p.d)} ${MON[p.m]} ${p.y}`;
}

/** "09 Dec 2026 14:05" in site time. */
export function siteDateTimeText(ms: number): string {
  const p = siteParts(ms);
  const min = new Date(ms + 5 * 3_600_000).getUTCMinutes();
  return `${siteDateText(ms)} ${p2(p.h)}:${p2(min)}`;
}

/** Bucket label of the tables and charts, as the web document shows it: "09:00", "04 Nov", "Nov". */
export function bucketLabel(
  ms: number,
  grain: PeriodGrain,
  o: { multiDay: boolean; multiYear: boolean },
): string {
  const p = siteParts(ms);
  if (grain === 'hour')
    return o.multiDay ? `${p2(p.d)} ${MON[p.m]} ${p2(p.h)}:00` : `${p2(p.h)}:00`;
  if (grain === 'day') return `${p2(p.d)} ${MON[p.m]}`;
  return o.multiYear ? `${MON[p.m]} ${p.y}` : (MON[p.m] as string);
}

export const numText = (v: number | null, dp = 0): string =>
  v === null
    ? '—'
    : v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });

// ---------------------------------------------------------------------------------------------- the period

export interface ReportWindow {
  /** Epoch ms, inclusive. */
  from: number;
  /** Epoch ms, exclusive (may be in the future while the period runs). */
  to: number;
  grain: PeriodGrain;
  /** Set when the requested rollup was replaced (hourly over more than 7 days). */
  notice: string | null;
  /** Bucket starts. The first bucket is the one that contains `from` (a partial first month is kept). */
  buckets: number[];
  labels: string[];
  periodText: string;
  rollupText: string;
  notes: string[];
}

/**
 * The period of a report, in site time (PKT). Always uses the request's `rollup`. The bucket list is built here
 * and never from `estimateReportRows`, which drops a partial first month.
 */
export function reportWindow(params: ReportParams, now: number): ReportWindow {
  let from: number;
  let to: number;
  if (params.period === 'custom') {
    from = Date.parse(params.from ?? '');
    to = Date.parse(params.to ?? '');
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from)
      throw new ReportError('The custom period is not valid.');
  } else {
    const c = resolvePeriod(params.period, now).current;
    from = c.from;
    to = c.to;
  }
  const r = reportRollup(from, to, params.rollup);
  const grain = r.rollup;
  const first =
    grain === 'hour'
      ? startOfSiteHour(from)
      : grain === 'day'
        ? startOfSiteDay(from)
        : startOfSiteMonth(from);
  const buckets = bucketStarts(first, to, grain);
  const multiDay = grain === 'hour' && to - from > 86_400_000;
  const multiYear = grain === 'month' && siteParts(from).y !== siteParts(to - 1).y;
  const labels = buckets.map((t) => bucketLabel(t, grain, { multiDay, multiYear }));
  const notes: string[] = [];
  if (r.notice) notes.push(r.notice);
  if (first !== from) notes.push('The first period is partial: it starts inside the period.');
  const a = siteDateText(from);
  const b = siteDateText(to - 1);
  return {
    from,
    to,
    grain,
    notice: r.notice,
    buckets,
    labels,
    periodText: `${a === b ? a : `${a} to ${b}`} (Pakistan Time)`,
    rollupText: grain === 'hour' ? 'Hourly' : grain === 'day' ? 'Daily' : 'Monthly',
    notes,
  };
}

/** Index of the bucket that holds `t`, or -1 when it is before the first bucket. */
export function bucketIndex(buckets: readonly number[], t: number): number {
  let lo = 0;
  let hi = buckets.length - 1;
  let at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((buckets[mid] as number) <= t) {
      at = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return at;
}

export function modelShell(
  title: string,
  subtitle: string,
  snap: HierarchySnapshot,
  w: ReportWindow,
  sourcesText: string,
  now: number,
  requester: ReportRequester | undefined,
): Pick<ReportModel, 'title' | 'subtitle' | 'generatedAt' | 'generatedBy' | 'meta'> {
  return {
    title,
    subtitle,
    generatedAt: toSiteIso(now),
    generatedBy: requester?.name ?? 'System',
    meta: {
      siteName: snap.siteName,
      sourcesText: sourcesText.slice(0, 1000),
      periodText: w.periodText,
      rollupText: w.rollupText,
    },
  };
}

// ---------------------------------------------------------------------------------------------- the sources

export interface SourceRef {
  kind: 'device' | 'node';
  id: string;
}

const retiredSet = (snap: HierarchySnapshot): Set<string> =>
  new Set([
    ...snap.retired.map((r) => r.id),
    ...snap.devices.filter((d) => !d.enabled).map((d) => d.id),
  ]);

function sourcesText(
  snap: HierarchySnapshot,
  sources: readonly SourceRef[],
  empty: string,
): string {
  if (sources.length === 0) return empty;
  const nodeName = new Map(snap.nodes.map((n) => [n.id, n.name]));
  const devName = new Map(snap.devices.map((d) => [d.id, d.name]));
  return sources
    .map((s) => (s.kind === 'node' ? nodeName.get(s.id) : devName.get(s.id)) ?? s.id)
    .join(', ');
}

export interface ListScope {
  /** Active meters in scope, by name. Retired meters are never in it. */
  active: DeviceRef[];
  /** Retired meters in scope (counted for the "retired excluded" note only). */
  retiredIds: string[];
  /** The retired set of the whole site. */
  allRetired: Set<string>;
  sourcesText: string;
  notes: string[];
}

/**
 * The meters of a list-type report (Data Health, Alarm Summary): an empty selection is every active meter;
 * a node is every meter below it; an ancestor and its descendant give each meter once. Nothing is summed.
 * Retired meters are never listed.
 */
export function listScope(snap: HierarchySnapshot, sources: readonly SourceRef[]): ListScope {
  const allRetired = retiredSet(snap);
  const byDevice = new Map(snap.devices.map((d) => [d.id, d]));
  const children = new Map<string, HierarchyNode[]>();
  for (const n of snap.nodes) {
    if (n.parentId === null) continue;
    const l = children.get(n.parentId) ?? [];
    l.push(n);
    children.set(n.parentId, l);
  }
  const byNode = new Map(snap.nodes.map((n) => [n.id, n]));
  const ids = new Set<string>();
  if (sources.length === 0) for (const d of snap.devices) ids.add(d.id);
  for (const s of sources) {
    if (s.kind === 'device') {
      if (!byDevice.has(s.id)) throw new ReportError('A selected meter no longer exists.');
      ids.add(s.id);
      continue;
    }
    const root = byNode.get(s.id);
    if (!root) throw new ReportError('A selected node no longer exists.');
    const stack = [root];
    for (let n = stack.pop(); n; n = stack.pop()) {
      if (n.deviceId) ids.add(n.deviceId);
      for (const c of children.get(n.id) ?? []) stack.push(c);
    }
  }
  let retiredIds = [...ids].filter((id) => allRetired.has(id));
  let active = [...ids]
    .filter((id) => !allRetired.has(id))
    .map((id) => byDevice.get(id) ?? { id, name: id, enabled: true })
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const notes: string[] = [];
  const only = sources.length === 1 && ids.size === 1 ? [...ids][0] : undefined;
  if (only !== undefined && allRetired.has(only)) {
    // Owner decision 2026-12-08: a retired meter that is the only selection shows its own data, with a note.
    const d = byDevice.get(only) ?? { id: only, name: only, enabled: false };
    active = [d];
    retiredIds = [];
    notes.push(`${d.name} is retired; showing its own data.`);
  } else if (sources.length > 0 && retiredIds.length > 0)
    notes.push(
      `${retiredIds.length} retired meter${retiredIds.length === 1 ? '' : 's'} in the selection ${retiredIds.length === 1 ? 'was' : 'were'} left out.`,
    );
  return {
    active,
    retiredIds,
    allRetired,
    sourcesText: sourcesText(snap, sources, 'All active meters'),
    notes,
  };
}

export interface SumScope {
  /** Devices whose energy is summed; retired ones are removed unless one is the only selection. Empty = the site total. */
  deviceIds: string[];
  sourcesText: string;
  notes: string[];
}

/**
 * The meters of a total-type report (CO2): the shared resolver `resolveCostDevices` (empty = site total, an
 * ancestor wins over its descendants, retired meters never counted). A device source maps to the node that
 * holds it; an unplaced device is taken as itself.
 */
export function sumScope(snap: HierarchySnapshot, sources: readonly SourceRef[]): SumScope {
  const allRetired = retiredSet(snap);
  const nodeOfDevice = new Map<string, string>();
  for (const n of snap.nodes)
    if (n.deviceId && !nodeOfDevice.has(n.deviceId)) nodeOfDevice.set(n.deviceId, n.id);
  const known = new Set(snap.devices.map((d) => d.id));
  const nodeIds: string[] = [];
  const unplaced: string[] = [];
  for (const s of sources) {
    if (s.kind === 'node') nodeIds.push(s.id);
    else {
      const node = nodeOfDevice.get(s.id);
      if (node) nodeIds.push(node);
      else if (known.has(s.id)) unplaced.push(s.id);
      else throw new ReportError('A selected meter no longer exists.');
    }
  }
  const notes: string[] = [];
  let picked: string[] = [];
  if (sources.length === 0 || nodeIds.length > 0) {
    const sel = resolveCostDevices(snap.nodes, snap.retired, nodeIds);
    if (sel.unknownIds.length > 0) throw new ReportError('A selected node no longer exists.');
    if (sel.droppedIds.length > 0)
      notes.push(
        'Some selected meters are already included in a parent total and were counted once.',
      );
    picked = sel.deviceIds;
  }
  const all = [...new Set([...picked, ...unplaced])];
  // Owner decision 2026-12-08: a retired meter that is the only selection shows its own data, with a note;
  // in a sum with other meters it is never counted.
  if (sources.length === 1 && all.length === 1 && allRetired.has(all[0] as string)) {
    const name = snap.devices.find((d) => d.id === all[0])?.name ?? (all[0] as string);
    notes.push(`${name} is retired; showing its own data.`);
    return { deviceIds: all, sourcesText: sourcesText(snap, sources, 'Site total'), notes };
  }
  const deviceIds = all.filter((id) => !allRetired.has(id));
  const dropped = new Set([
    ...all.filter((id) => allRetired.has(id)),
    ...sources.filter((s) => s.kind === 'device' && allRetired.has(s.id)).map((s) => s.id),
  ]).size;
  if (dropped > 0)
    notes.push(`${dropped} retired meter${dropped === 1 ? ' is' : 's are'} not counted.`);
  return { deviceIds, sourcesText: sourcesText(snap, sources, 'Site total'), notes };
}
