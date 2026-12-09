/**
 * Report template 1, Energy Usage (B5.4t), and the pieces templates 2 and 3 share: the ports they call, source
 * resolution, the site-time period and bucket axis, and the text helpers. Everything here is the server twin of
 * the web report (`features/reports/energy-usage/model.ts` and `v2/view.ts`); the golden file
 * `packages/contracts/fixtures/report-energy-parity.json` is asserted by jest and by vitest, so the two cannot drift.
 *
 * Rules (the meter-selection rule): an empty selection is the site total; an ancestor wins over its descendants;
 * retired meters are never counted in a sum (a selection of exactly one retired meter shows its own history, as
 * the shared resolver does); missing data is null and shown as a dash, never 0.
 */
import {
  REPORT_FLAG_GAP,
  REPORT_FLAG_PARTIAL,
  REPORT_FLAG_RESET,
  REPORT_SCHEMA_VERSION,
  isNonMeteredKind,
  reportRollup,
  resolvePeriod,
  siteMidnight,
  siteParts,
  startOfSiteDay,
  startOfSiteMonth,
  SITE_OFFSET_MS,
  type CostResponse,
  type EnergyBucket,
  type EnergyGrain,
  type EnergyUsageReportDoc,
  type HierarchyNode,
  type HierarchyResponse,
  type NodeEnergy,
  type ReportModel,
  type ReportParams,
  type ReportRollup,
  type ReportSource,
} from '@qtech-ems/contracts';
import { resolveCostDevices } from '../../cost/cost.sources';
import {
  ReportError,
  throwIfAborted,
  type ReportPorts,
  type ReportRequester,
  type ReportTemplate,
} from '../report.model';

/* ------------------------------------------------------------------------------------------------------------ */
/* Ports                                                                                                        */
/* ------------------------------------------------------------------------------------------------------------ */

/** One analog stat entry (the part of `StatEntry` the templates read). */
export interface PortStatEntry {
  key: string;
  unit: string | null;
  max: number | null;
  maxAt: string | null;
}

/**
 * What templates 1 to 3 may call. The reports module (B5.4e) implements each method on the existing service
 * (`HierarchyService`, `NodeEnergyService`, `StatsService`, `CostService`, `SettingsService`); this card never edits
 * those services. Every method takes the runner's `signal` as its last argument and must stop work when it aborts.
 */
export interface ReportDataPorts extends ReportPorts {
  /** The site (the only one when `siteId` is absent) and its display name. */
  resolveSite(
    siteId: string | undefined,
    signal: AbortSignal,
  ): Promise<{ siteId: string; name: string }>;
  /** `GET /hierarchy` of the site. */
  hierarchy(siteId: string, signal: AbortSignal): Promise<HierarchyResponse>;
  /** The call `GET /energy/nodes` makes. */
  nodeEnergy(
    q: { siteId: string; tagKey: string; from: Date; to: Date; grain: EnergyGrain },
    signal: AbortSignal,
  ): Promise<NodeEnergy>;
  /** Stats of one device's analog tags over [from, to): the maximum with its time (`StatsService.stats`). */
  stats(
    deviceId: string,
    keys: string[],
    from: Date,
    to: Date,
    signal: AbortSignal,
  ): Promise<{ stats: PortStatEntry[] }>;
  /** `GET /cost` with grain total; empty `nodeIds` is the site total. */
  cost(q: { nodeIds: string[]; from: Date; to: Date }, signal: AbortSignal): Promise<CostResponse>;
  /** Site settings: contract MDI and emission factor (null = not set). */
  siteSettings(
    siteId: string,
    signal: AbortSignal,
  ): Promise<{ contractMdiKw: number | null; emissionFactorKgPerKwh: number | null }>;
}

/** Stops waiting for `work` the moment the run is aborted (the work itself is told through `signal` as well). */
export function guarded<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  try {
    throwIfAborted(signal);
  } catch (e) {
    return Promise.reject(e instanceof Error ? e : new ReportError('The report was stopped.'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void =>
      reject(
        signal.reason instanceof Error ? signal.reason : new ReportError('The report was stopped.'),
      );
    signal.addEventListener('abort', onAbort, { once: true });
    let p: Promise<T>;
    try {
      p = work();
    } catch (e) {
      signal.removeEventListener('abort', onAbort);
      reject(e instanceof Error ? e : new Error(String(e)));
      return;
    }
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** Runs `fn` over `items` with at most `limit` in flight; stops taking new items once aborted. Order is kept. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  signal: AbortSignal,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      throwIfAborted(signal);
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Site time, buckets and text (twins of web `energy/model.ts` and `v2/view.ts`)                                 */
/* ------------------------------------------------------------------------------------------------------------ */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number): string => String(n).padStart(2, '0');

/** ISO string with the +05:00 offset. */
export function toSiteIso(ms: number): string {
  return `${new Date(ms + SITE_OFFSET_MS).toISOString().slice(0, 19)}+05:00`;
}

const siteDate = (ms: number): string => {
  const p = siteParts(ms);
  return `${p2(p.d)} ${MON[p.m]} ${p.y}`;
};

/** "03 Dec 2026" or "04 Nov 2026 to 03 Dec 2026" for a range whose end is exclusive. */
export function rangeText(from: number, to: number): string {
  const last = to - DAY;
  return from >= last ? siteDate(from) : `${siteDate(from)} to ${siteDate(last)}`;
}

export const rollupLabel = (g: ReportRollup): string =>
  g === 'hour' ? 'Hourly' : g === 'day' ? 'Daily' : 'Monthly';

/** "09:00", "04 Nov", "Nov": the bucket label of tables and charts. */
export function bucketText(
  ms: number,
  grain: ReportRollup,
  opts: { multiDay?: boolean; multiYear?: boolean } = {},
): string {
  const p = siteParts(ms);
  if (grain === 'hour')
    return opts.multiDay ? `${p2(p.d)} ${MON[p.m]} ${p2(p.h)}:00` : `${p2(p.h)}:00`;
  if (grain === 'day') return `${p2(p.d)} ${MON[p.m]}`;
  return opts.multiYear ? `${MON[p.m]} ${p.y}` : MON[p.m]!;
}

/** "04 Nov 14:35" in site time: when a peak happened. */
export function dateTimeLabel(ms: number): string {
  const p = siteParts(ms);
  const min = new Date(ms + SITE_OFFSET_MS).getUTCMinutes();
  return `${p2(p.d)} ${MON[p.m]} ${p2(p.h)}:${p2(min)}`;
}

/** Number with thousands separators and a fixed number of decimals; null is an em dash. */
export const kwhText = (v: number | null, dp = 0): string =>
  v === null
    ? '—'
    : v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });

/** A part as a percentage of the total (full precision); null for no data or a total that is zero or negative. */
export function sharePct(part: number | null, total: number | null): number | null {
  if (part === null || total === null || !(total > 0)) return null;
  return (100 * part) / total;
}

const sumOrNull = (xs: (number | null)[]): number | null => {
  const some = xs.filter((x): x is number => x !== null);
  return some.length ? some.reduce((a, b) => a + b, 0) : null;
};
const round3 = (n: number): number => Math.round(n * 1000) / 1000;
export const round1 = (n: number): number => Math.round(n * 10) / 10;

function floorToGrain(ms: number, grain: ReportRollup): number {
  if (grain === 'hour') return Math.floor((ms + SITE_OFFSET_MS) / HOUR) * HOUR - SITE_OFFSET_MS;
  if (grain === 'day') return startOfSiteDay(ms);
  return startOfSiteMonth(ms);
}

function nextBucket(ms: number, grain: ReportRollup): number {
  if (grain === 'hour') return ms + HOUR;
  if (grain === 'day') return ms + DAY;
  const p = siteParts(ms);
  return siteMidnight(p.y, p.m + 1, 1);
}

/**
 * The real bucket list of a report: every bucket start covering [from, to), the first one floored to its grain
 * (a partial first month is kept). Never replace this with `estimateReportRows`, which only counts.
 */
export function reportBuckets(from: number, to: number, grain: ReportRollup): number[] {
  const out: number[] = [];
  for (let t = floorToGrain(from, grain); t < to; t = nextBucket(t, grain)) out.push(t);
  return out;
}

export { nextBucket as nextReportBucket };

/** The window a run reads: a preset or a custom range, ended at the end of today, with the effective rollup. */
export interface ReportWindow {
  from: number;
  /** Exclusive. */
  to: number;
  rollup: ReportRollup;
  /** "Hourly rollup is limited to 7 days, so this report uses Daily." or null. */
  notice: string | null;
}

export function reportWindow(params: ReportParams, now: number): ReportWindow {
  let from: number;
  let to: number;
  if (params.period === 'custom') {
    from = Date.parse(params.from ?? '');
    to = Date.parse(params.to ?? '');
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from)
      throw new ReportError('Choose a valid start and end for the custom range.');
  } else {
    const c = resolvePeriod(params.period, now).current;
    from = c.from;
    to = c.to;
  }
  // A running period stops at the end of today (the web clampToToday).
  to = Math.max(from + DAY, Math.min(to, startOfSiteDay(now) + DAY));
  const r = reportRollup(from, to, params.rollup);
  return { from, to, rollup: r.rollup, notice: r.notice };
}

/** Bucket value in kWh or kvarh from the counter's own unit; null when unusable (never 0). */
const UNIT_DIVISOR: Record<string, number> = {
  Wh: 1000,
  kWh: 1,
  VARh: 1000,
  kVARh: 1,
  varh: 1000,
  kvarh: 1,
  VAh: 1000,
  kVAh: 1,
};
export function bucketValue(b: EnergyBucket, rawUnit: string | null): number | null {
  const div = rawUnit === null ? undefined : UNIT_DIVISOR[rawUnit];
  if (b.energy !== null && b.energy !== undefined && div !== undefined) {
    const n = Number(b.energy);
    if (Number.isFinite(n)) return n / div;
  }
  if (typeof b.energyKwh === 'number' && Number.isFinite(b.energyKwh)) return b.energyKwh;
  return null;
}

/** Trailing buckets with no value are not rows (the period has not produced data yet). */
export function trimTrailingEmpty<T>(items: T[], has: (x: T) => boolean): T[] {
  let n = items.length;
  while (n > 0 && !has(items[n - 1]!)) n--;
  return n === items.length ? items : items.slice(0, n);
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Source resolution                                                                                            */
/* ------------------------------------------------------------------------------------------------------------ */

const UNASSIGNED_PREFIX = 'unassigned:';
export const RETIRED_NOT_COUNTED = 'Retired meter: not counted in totals';
export const OVERLAP_NOTE =
  'Some selected meters are already included in a parent total and were counted once.';

export type ScopeMode = 'device' | 'total' | 'sum' | 'empty' | 'unknown';

export interface ScopeSource {
  selectionId: string;
  label: string;
  mode: ScopeMode;
  /** Devices to read, de-duplicated, in tree order. */
  deviceIds: string[];
  meterCount: number;
  /** Retired meters among `deviceIds`; only a selection of exactly one retired meter reads one. */
  retiredDeviceIds: string[];
  retiredExcluded?: boolean;
}

export interface Scope {
  /** What the user asked for, as node ids and `unassigned:<device>`; empty = the site total. */
  requested: string[];
  /** After the ancestor-wins pruning (the site root when nothing was asked for). */
  selection: string[];
  sources: ScopeSource[];
  /** The ticked meters overlapped and were counted once. */
  overlap: boolean;
  /** The selection is the site total: nothing asked for, or just the site root. */
  siteTotal: boolean;
  /** Every device the sources read, once. */
  deviceIds: string[];
  deviceNames: ReadonlyMap<string, string>;
}

/** The mode of a node the way the web resolver names it (total meter, sum of children, a single meter). */
function modeOf(
  byId: ReadonlyMap<string, HierarchyNode>,
  children: ReadonlyMap<string, HierarchyNode[]>,
  retired: ReadonlySet<string>,
  id: string,
  depth = 0,
): 'total' | 'sum' | 'device' {
  const node = byId.get(id);
  if (!node) return 'sum';
  if (node.kind === 'meter') return 'device';
  const kids = children.get(node.id) ?? [];
  if (kids.some((k) => k.kind === 'meter' && k.isTotal && k.deviceId && !retired.has(k.deviceId)))
    return 'total';
  if (depth > 8) return 'sum';
  if (kids.length === 1 && isNonMeteredKind(kids[0]!.kind))
    return modeOf(byId, children, retired, kids[0]!.id, depth + 1);
  return 'sum';
}

export function resolveScope(h: HierarchyResponse, refs: ReportParams['sources']): Scope {
  const nodes = h.nodes;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const children = new Map<string, HierarchyNode[]>();
  for (const n of nodes) {
    if (n.parentId === null) continue;
    const l = children.get(n.parentId) ?? [];
    l.push(n);
    children.set(n.parentId, l);
  }
  const root = nodes.find((n) => n.parentId === null);
  if (!root) throw new ReportError('This site has no meters set up yet.');
  const retired = new Set(h.retired.map((r) => r.id));
  const deviceNames = new Map<string, string>();
  for (const d of [...h.unassigned, ...h.retired]) deviceNames.set(d.id, d.name);
  for (const n of nodes) if (n.deviceId) deviceNames.set(n.deviceId, n.name);
  const unassignedNames = new Map(h.unassigned.map((d) => [d.id, d.name]));

  // A device source is the hierarchy node that holds it; a device that is not placed is taken as itself.
  const requested = [
    ...new Set(
      refs.map((r) =>
        r.kind === 'node'
          ? r.id
          : (nodes.find((n) => n.deviceId === r.id)?.id ?? `${UNASSIGNED_PREFIX}${r.id}`),
      ),
    ),
  ];
  const known = requested.filter((id) => byId.has(id));
  const dropped = new Set(
    known.length > 0 ? resolveCostDevices(nodes, h.retired, known).droppedIds : [],
  );
  const selection = requested.length === 0 ? [root.id] : requested.filter((id) => !dropped.has(id));
  const overlap = requested.length > 0 && selection.length < requested.length;
  const alone = selection.length === 1;

  const make = (
    id: string,
    label: string,
    mode: ScopeMode,
    ids: string[],
    extra: Partial<ScopeSource> = {},
  ): ScopeSource => {
    const deviceIds = [...new Set(ids)];
    return {
      selectionId: id,
      label,
      mode: deviceIds.length === 0 && mode !== 'unknown' ? 'empty' : mode,
      deviceIds,
      meterCount: deviceIds.length,
      retiredDeviceIds: deviceIds.filter((d) => retired.has(d)),
      ...extra,
    };
  };

  const placedIds = new Set(nodes.map((n) => n.deviceId).filter(Boolean));
  const unassignedIds = new Set(h.unassigned.map((d) => d.id));
  // Server-side validation: a source must exist in this site's hierarchy (never trust the request).
  for (const id of requested) {
    if (id.startsWith(UNASSIGNED_PREFIX)) {
      const dev = id.slice(UNASSIGNED_PREFIX.length);
      if (!unassignedIds.has(dev) && !(retired.has(dev) && !placedIds.has(dev)))
        throw new ReportError('A selected meter no longer exists.');
    } else if (!byId.has(id)) throw new ReportError('A selected node no longer exists.');
  }

  const sources = selection.map((id): ScopeSource => {
    if (id.startsWith(UNASSIGNED_PREFIX)) {
      const dev = id.slice(UNASSIGNED_PREFIX.length);
      const name = deviceNames.get(dev) ?? dev;
      if (retired.has(dev)) {
        // A retired meter that is not placed: alone it shows its own history, in a mix it adds nothing.
        if (alone) return make(id, name, 'device', [dev]);
        return make(id, name, 'empty', [], { retiredExcluded: true });
      }
      return make(id, unassignedNames.get(dev) ?? name, 'device', [dev]);
    }
    const node = byId.get(id);
    if (!node) return make(id, id, 'unknown', []);
    if (node.kind === 'meter' && node.deviceId && retired.has(node.deviceId)) {
      // Retired meters are never counted; one picked alone shows its own history, in a mix it adds nothing.
      if (alone) return make(id, node.name, 'device', [node.deviceId]);
      return make(id, node.name, 'empty', [], { retiredExcluded: true });
    }
    const ids = resolveCostDevices(nodes, h.retired, [id]).deviceIds;
    return make(id, node.name, modeOf(byId, children, retired, id), ids);
  });

  // The site total reads "Site total (<its meter>)" or "Site total (sum of n meters)".
  if (requested.length === 0 && sources[0]) {
    const s = sources[0];
    const meter = s.mode === 'total' ? deviceNames.get(s.deviceIds[0]!) : undefined;
    sources[0] = { ...s, label: `Site total (${meter ?? `sum of ${s.meterCount} meters`})` };
  }

  return {
    requested,
    selection,
    sources,
    overlap,
    siteTotal: requested.length === 0 || (selection.length === 1 && selection[0] === root.id),
    deviceIds: [...new Set(sources.flatMap((s) => s.deviceIds))],
    deviceNames,
  };
}

/** Notes every demand-like report gives about what the selection could not read (retired, unknown, empty). */
export function scopeNotes(scope: Scope): string[] {
  const out: string[] = [];
  for (const s of scope.sources) {
    if (s.mode === 'unknown')
      out.push(`${s.label}: no longer in the hierarchy, so it has no data.`);
    else if (s.mode === 'empty')
      out.push(
        s.retiredExcluded
          ? `${s.label}: ${RETIRED_NOT_COUNTED}.`
          : `${s.label}: no meters below it, so it has no data.`,
      );
    if (s.retiredDeviceIds.length > 0)
      out.push(`${s.label}: retired meter, showing its own history (not counted in any total).`);
  }
  if (scope.overlap) out.push(OVERLAP_NOTE);
  return out;
}

/** Text of the sources line of a model: labels joined, clipped to the contract's length. */
export function sourcesText(scope: Scope): string {
  const t = scope.sources.map((s) => s.label).join(', ');
  return t.length <= 1000 ? t : `${scope.sources.length} sources`;
}

/** A cell string within the contract's 1000 characters. */
export const clip = (s: string, n = 200): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

/* ------------------------------------------------------------------------------------------------------------ */
/* Energy Usage                                                                                                 */
/* ------------------------------------------------------------------------------------------------------------ */

export const ENERGY_TAG = 'e_act_del';

/** What the Energy cost tile shows (web `CostTile`, without the loading state). */
export type CostTile =
  | { state: 'value'; total: number; note: string }
  | { state: 'unset' }
  /** Not defined for this selection (only unassigned meters, which carry no tariff). */
  | { state: 'na' }
  /** Server only: the cost port failed, so the tile says so instead of "Set tariff". Never in the golden. */
  | { state: 'error' };

export interface EnergyUsageInput {
  site: { id: string | null; name: string };
  scope: Scope;
  data: NodeEnergy;
  from: number;
  to: number;
  rollup: ReportRollup;
  preset: string;
  now: number;
  includeQuality: boolean;
  /** Site emission factor (kgCO2e per kWh); null = not set. */
  factor: number | null;
  cost: CostTile;
  generatedBy: string;
}

const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;

/** The saved-run document of the web report (`buildEnergyUsageReport`), built from the same inputs. */
export function buildEnergyDoc(i: EnergyUsageInput): EnergyUsageReportDoc {
  const { data, scope, rollup } = i;
  const sources = scope.sources;
  const deviceIds = [...new Set(sources.flatMap((s) => s.deviceIds))];

  type Cell = { value: number | null; partial: boolean; gap: boolean; reset: boolean };
  const series = new Map<string, Map<number, { b: EnergyBucket; unit: string | null }>>();
  for (const d of data.devices) {
    if (d.tagKey !== ENERGY_TAG) continue;
    const m = series.get(d.deviceId) ?? new Map();
    for (const b of d.series) m.set(Date.parse(b.ts), { b, unit: d.unit });
    series.set(d.deviceId, m);
  }
  const rows = reportBuckets(i.from, i.to, rollup)
    .map((ts) => {
      const cells = new Map<string, Cell>();
      for (const id of deviceIds) {
        const hit = series.get(id)?.get(ts);
        cells.set(
          id,
          hit
            ? {
                value: bucketValue(hit.b, hit.unit),
                partial: !hit.b.complete,
                gap: hit.b.nGap > 0,
                reset: hit.b.nReset > 0,
              }
            : { value: null, partial: false, gap: false, reset: false },
        );
      }
      return { ts, cells };
    })
    // Periods that have started; a future or empty bucket is not a row.
    .filter((r) => r.ts <= i.now || deviceIds.some((d) => r.cells.get(d)!.value !== null));

  const nodeById = new Map(data.nodes.map((n) => [n.nodeId, n]));
  const devById = new Map(data.devices.map((d) => [d.deviceId, d]));

  const buckets = rows.map((r) => {
    let flags = 0;
    const values = sources.map((s) => {
      let v: number | null = null;
      for (const d of s.deviceIds) {
        const c = r.cells.get(d);
        if (!c) continue;
        if (c.value !== null) v = (v ?? 0) + c.value;
        if (c.partial) flags |= REPORT_FLAG_PARTIAL;
        if (c.gap) flags |= REPORT_FLAG_GAP;
        if (c.reset) flags |= REPORT_FLAG_RESET;
      }
      return v === null ? null : round3(v);
    });
    return { ts: toSiteIso(r.ts), values, flags };
  });

  const reportSources: ReportSource[] = sources.map((s) => {
    const node = nodeById.get(s.selectionId);
    let total: number | null;
    let complete: boolean;
    if (s.retiredExcluded) {
      // Excluded from the selection: no kWh figure beside "not counted in totals".
      total = null;
      complete = false;
    } else if (node) {
      total = node.total;
      complete = node.complete;
    } else {
      const ds = s.deviceIds.map((d) => devById.get(d)).filter((d) => !!d);
      const present = ds.filter((d) => d!.total !== null);
      total = present.length ? present.reduce((a, d) => a + (d!.total as number), 0) : null;
      complete = ds.length > 0 && ds.every((d) => d!.complete);
    }
    let partial = 0;
    let gap = 0;
    let reset = 0;
    let missing = 0;
    for (const r of rows) {
      const cells = s.deviceIds.map((d) => r.cells.get(d)).filter((c) => !!c);
      if (cells.some((c) => c!.partial)) partial++;
      if (cells.some((c) => c!.gap)) gap++;
      if (cells.some((c) => c!.reset)) reset++;
      if (r.ts <= i.now && cells.length > 0 && cells.every((c) => c!.value === null)) missing++;
    }
    return {
      id: s.selectionId,
      label: s.label,
      mode: s.mode,
      meterCount: s.meterCount,
      total: total === null ? null : round3(total),
      complete,
      partialBuckets: partial,
      gapBuckets: gap,
      resetBuckets: reset,
      missingBuckets: missing,
    };
  });

  const doc: EnergyUsageReportDoc = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    template: 'energy_usage',
    siteId: i.site.id,
    siteName: i.site.name,
    tz: 'Asia/Karachi',
    generatedAt: toSiteIso(i.now),
    generatedBy: i.generatedBy,
    period: {
      preset: i.preset,
      label: i.preset,
      from: toSiteIso(i.from),
      to: toSiteIso(i.to),
    },
    rollup,
    tagKey: ENERGY_TAG,
    unit: data.unit,
    includeQuality: i.includeQuality,
    ...(i.factor ? { emissionFactorKgPerKwh: i.factor } : {}),
    sources: reportSources,
    buckets,
    notes: [],
  };
  doc.notes = i.includeQuality ? qualityNotes(doc, sources, data) : [];
  return doc;
}

/** Plain-language data-quality notes, one line each. Empty when everything is complete. */
function qualityNotes(
  doc: EnergyUsageReportDoc,
  sources: readonly ScopeSource[],
  data: NodeEnergy,
): string[] {
  const unit = doc.rollup;
  const out: string[] = [];
  doc.sources.forEach((s, k) => {
    if (s.mode === 'unknown')
      out.push(`${s.label}: no longer in the hierarchy, so it has no data.`);
    else if (s.mode === 'empty')
      out.push(
        sources[k]?.retiredExcluded
          ? `${s.label}: ${RETIRED_NOT_COUNTED}.`
          : `${s.label}: no meters below it, so it has no data.`,
      );
    else if (s.total === null) out.push(`${s.label}: no readings in this period.`);
    const bits: string[] = [];
    if (s.resetBuckets > 0)
      bits.push(
        `${plural(s.resetBuckets, unit)} with a counter reset (the reset is excluded, not counted as a spike)`,
      );
    if (s.gapBuckets > 0)
      bits.push(
        `${plural(s.gapBuckets, unit)} with a communication gap (energy during the gap is not estimated)`,
      );
    const onlyPartial = Math.max(0, s.partialBuckets - s.gapBuckets - s.resetBuckets);
    if (onlyPartial > 0) bits.push(`${plural(onlyPartial, unit)} only partly reported`);
    if (s.missingBuckets > 0) bits.push(`${plural(s.missingBuckets, unit)} with no data`);
    if (bits.length) out.push(`${s.label}: ${bits.join('; ')}.`);
    if (sources[k] && sources[k]!.retiredDeviceIds.length > 0)
      out.push(`${s.label}: retired meter, showing its own history (not counted in any total).`);
  });
  const seen = new Set<string>();
  let shared = false;
  for (const s of sources) {
    for (const d of s.deviceIds) if (seen.has(d)) shared = true;
    s.deviceIds.forEach((d) => seen.add(d));
  }
  if (shared)
    out.push(
      'Some sources overlap (for example an incomer and its feeders). Each total is correct on its own; do not add the totals together.',
    );
  for (const w of data.warnings) out.push(w);
  return out;
}

/** The display model of the Energy Usage document (web `energyView`, as a `ReportModel`). */
export function energyModelOf(
  doc: EnergyUsageReportDoc,
  i: Pick<EnergyUsageInput, 'cost' | 'factor' | 'now'> & {
    scope: Scope;
    notice: string | null;
  },
): ReportModel {
  const grain = doc.rollup;
  const from = Date.parse(doc.period.from);
  const to = Date.parse(doc.period.to);
  const multiDay = grain === 'hour' && to - from > DAY;
  const multiYear = grain === 'month' && siteParts(from).y !== siteParts(to - 1).y;
  let bins = doc.buckets.map((b) => ({
    label: bucketText(Date.parse(b.ts), grain, { multiDay, multiYear }),
    v: sumOrNull(b.values),
  }));
  while (bins.length > 0 && bins[bins.length - 1]!.v === null) bins = bins.slice(0, -1);

  const total = sumOrNull(doc.sources.map((s) => s.total));
  const peak = bins.reduce<{ label: string; v: number } | null>(
    (m, x) => (x.v !== null && (m === null || x.v > m.v) ? { label: x.label, v: x.v } : m),
    null,
  );
  const factor = i.factor ?? doc.emissionFactorKgPerKwh ?? null;
  const cost = i.cost;
  const kpis: ReportModel['kpis'] = [
    { label: 'Total energy', value: kwhText(total), unit: 'kWh' },
    {
      label: `Average per ${grain}`,
      value: kwhText(
        total !== null && bins.length ? total / bins.length : total === null ? null : 0,
      ),
      unit: 'kWh',
    },
    {
      label: `Highest ${grain}`,
      value: peak ? kwhText(peak.v) : '-',
      unit: 'kWh',
      note: peak?.label ?? '',
    },
    cost.state === 'value'
      ? { label: 'Energy cost', value: kwhText(cost.total), unit: 'PKR', note: cost.note }
      : {
          label: 'Energy cost',
          value: '—',
          unit: 'PKR',
          note:
            cost.state === 'unset'
              ? 'Set tariff in Setup'
              : cost.state === 'error'
                ? 'Cost not available right now'
                : 'Not available for unassigned meters',
        },
    {
      label: 'Carbon',
      value: factor && total !== null ? kwhText((total * factor) / 1000, 1) : '—',
      unit: 'tCO2e',
      note: factor ? '' : 'No emission factor set',
    },
  ];

  const notes = [
    ...(i.notice ? [i.notice] : []),
    ...doc.notes,
    ...(i.scope.overlap ? [OVERLAP_NOTE] : []),
  ];
  const table: ReportModel['table'] = {
    headers: ['Period', 'Energy (kWh)', 'Share of total (%)'],
    rows: bins.map((b) => [
      b.label,
      // A period with no data is a dash, never 0.
      b.v === null ? null : Math.round(b.v),
      sharePct(b.v, total),
    ]),
    shareCol: 2,
    totalRow: ['Total', total === null ? null : Math.round(total), sharePct(total, total)],
  };
  return {
    title: 'Energy Usage',
    subtitle: `${rollupLabel(grain)} energy, ${rangeText(from, to)}`,
    generatedAt: doc.generatedAt,
    generatedBy: doc.generatedBy,
    meta: {
      siteName: clip(doc.siteName),
      sourcesText: sourcesText(i.scope),
      periodText: `${rangeText(from, to)} (Pakistan Time)`,
      rollupText: rollupLabel(grain),
    },
    kpis,
    chart: {
      kind: 'bar',
      categories: bins.map((b) => b.label),
      series: [{ name: 'Energy', data: bins.map((b) => b.v) }],
      yName: 'kWh',
      unit: 'kWh',
      legend: false,
    },
    table,
    subTables:
      doc.sources.length > 1
        ? [
            {
              title: 'By source',
              headers: ['Source', 'Energy (kWh)'],
              rows: doc.sources.map((s) => [
                clip(s.label),
                s.total === null ? null : Math.round(s.total),
              ]),
            },
          ]
        : [],
    notes: notes.map((n) => clip(n, 500)),
  };
}

/** Cost query of a selection, as the web `costQuery`: empty = site total; only unassigned meters = not available. */
export function costNodeIds(scope: Scope): string[] | 'na' {
  if (scope.requested.length === 0) return [];
  if (scope.requested.every((s) => s.startsWith(UNASSIGNED_PREFIX))) return 'na';
  return scope.selection.filter((s) => !s.startsWith(UNASSIGNED_PREFIX));
}

async function costTile(
  ports: ReportDataPorts,
  scope: Scope,
  from: number,
  to: number,
  signal: AbortSignal,
): Promise<CostTile> {
  const nodeIds = costNodeIds(scope);
  if (nodeIds === 'na') return { state: 'na' };
  try {
    const c = await guarded(signal, () =>
      ports.cost({ nodeIds, from: new Date(from), to: new Date(to) }, signal),
    );
    if (c.configured && c.totals.total !== null)
      return { state: 'value', total: c.totals.total, note: '' };
    return { state: 'unset' };
  } catch (e) {
    // A run that was stopped stays stopped; a cost that cannot be read says so.
    throwIfAborted(signal);
    if (e instanceof ReportError) throw e;
    return { state: 'error' };
  }
}

export function energyUsageTemplate(): ReportTemplate<ReportDataPorts> {
  return {
    id: 'energy_usage',
    label: 'Energy Usage',
    description: 'Energy used by the chosen meters over a period.',
    async build(
      ports: ReportDataPorts,
      params: ReportParams,
      signal: AbortSignal,
      requester?: ReportRequester,
    ): Promise<ReportModel> {
      const now = ports.now();
      const win = reportWindow(params, now);
      const site = await guarded(signal, () => ports.resolveSite(params.siteId, signal));
      const [hierarchy, settings] = await Promise.all([
        guarded(signal, () => ports.hierarchy(site.siteId, signal)),
        guarded(signal, () => ports.siteSettings(site.siteId, signal)),
      ]);
      const scope = resolveScope(hierarchy, params.sources);
      const [data, cost] = await Promise.all([
        guarded(signal, () =>
          ports.nodeEnergy(
            {
              siteId: site.siteId,
              tagKey: ENERGY_TAG,
              from: new Date(win.from),
              to: new Date(win.to),
              grain: win.rollup,
            },
            signal,
          ),
        ),
        costTile(ports, scope, win.from, win.to, signal),
      ]);
      throwIfAborted(signal);
      const input: EnergyUsageInput = {
        site: { id: site.siteId, name: site.name },
        scope,
        data,
        from: win.from,
        to: win.to,
        rollup: win.rollup,
        preset: params.period,
        now,
        includeQuality: params.includeQuality,
        factor: settings.emissionFactorKgPerKwh,
        cost,
        generatedBy: requester?.name ?? 'Unknown',
      };
      return energyModelOf(buildEnergyDoc(input), { ...input, notice: win.notice });
    },
  };
}
