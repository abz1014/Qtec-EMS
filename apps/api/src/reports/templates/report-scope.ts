import {
  isNonMeteredKind,
  periodNeedsSubHourData,
  SUB_HOUR_DAY_START_MESSAGE,
  rebucketManyToProductionPeriods,
  reportBucketStarts,
  reportPeriodWindow,
  reportMidnightNote,
  reportRangeText,
  reportRawRange,
  reportRollup,
  reportUsesProductionDay,
  siteParts,
  toSiteIso,
  SITE_OFFSET_MS,
  type AverageBasis,
  type AverageUnit,
  type CostResponse,
  type EnergyGrain,
  type HierarchyDeviceRef,
  type HierarchyNode,
  type HierarchyResponse,
  type HierarchyRetiredDevice,
  type MissingReason,
  type NodeEnergy,
  type NodeEnergyDevice,
  type PeriodCut,
  type PeriodGrain,
  type PlaceLink,
  type ReportModel,
  type ReportParams,
  retirementShare,
  fromFeedersNote,
  missingIncomers,
} from '@qtech-ems/contracts';
import { Logger } from '@nestjs/common';
import { withHeldCheckLimit } from '../../energy-guard/held-check-limit';
import { HELD_NOTE_FAILED } from '../../energy-guard/held-report-note';
import { dropMinusZero } from '../render/format';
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
  /** When a retired meter was retired (OD-05, C-4); absent/null = no known date (never counted). */
  retiredAt?: string | Date | null;
}

/**
 * The hierarchy of one site as every template needs it, the one hierarchy port (B5.4e wires it from
 * `HierarchyService` and the device list, see `hierarchySnapshot`).
 *
 * `retired` lists EVERY disabled meter: a placed one with its `nodeId`, and a disabled meter that is not placed in
 * the tree with `nodeId: ''` (`HierarchyService.get` itself lists retired meters only when they are placed).
 */
export interface HierarchySnapshot {
  siteId: string;
  siteName: string;
  nodes: HierarchyNode[];
  retired: HierarchyRetiredDevice[];
  /** Enabled devices of the site that are not placed in the tree. */
  unassigned: HierarchyDeviceRef[];
  /** Every device of the site, retired and unplaced ones included. */
  devices: DeviceRef[];
  /**
   * Only from `snapshotForWindow`: device id -> epoch ms of the retirement date, for a retired meter that counts for
   * part of the window. Periods that start at or after it are out of that meter's scope (not "no data").
   */
  countedUntil?: Record<string, number>;
  /**
   * Only from `snapshotForWindow`: placed retired meters whose retirement date is at or before the window start. They
   * count for no part of the window; a view of such a meter alone says "not counted", not "no data".
   */
  retiredBefore?: string[];
  /** Replaced meters (F-11): old meter to the current meter of its place, for those there in the period. */
  partOf?: ReadonlyMap<string, string>;
}

/** The part of `StatEntry` the templates read: one analog tag's maximum with its time. */
export interface PortStatEntry {
  key: string;
  unit: string | null;
  max: number | null;
  maxAt: string | null;
}

/** One device's availability over the period, as `DataHealthService.summary` returns it (DEV-005). */
export interface AvailabilityRow {
  id: string;
  /** Percentage 0-100. */
  pct: number;
  /** Newest good minute in range (ISO UTC), or null. */
  lastGood: string | null;
}

/** Where a device is and whether it reports now (the topology view: connection, online, last good sample). */
export interface DeviceLiveStatus {
  id: string;
  /** The connection (gateway) the device is on, or null when unknown. */
  gateway: string | null;
  online: boolean;
  /** Newest good sample (ISO), or null. */
  lastSeen: string | null;
}

/** One alarm occurrence, as the alarm repository holds it, with the texts the port builds from its rule. */
export interface AlarmRow {
  id: string;
  /** '' = a site-wide alarm. */
  deviceId: string;
  priority: 'high' | 'medium' | 'low' | 'info';
  state: 'active' | 'cleared';
  startedAt: Date;
  acknowledgedAt: Date | null;
  shelvedUntil: Date | null;
  suppressed: boolean;
  /** The kind of alarm, as a label ("Voltage unbalance"). */
  type: string;
  message: string;
}

export interface AlarmPage {
  items: AlarmRow[];
  /** Opaque cursor for the next page, null on the last page. */
  next: unknown;
}

export interface ScopePorts extends ReportPorts {
  /** The site's replaced meters (F-11), undone links left out. Absent or empty = no place has earlier meters. */
  places?(siteId: string, signal: AbortSignal): Promise<PlaceLink[]>;
  /** Which of these meters have this counter in an energy unit. */
  countersOf?(meters: readonly string[], tagKey: string, signal: AbortSignal): Promise<string[]>;
  /** The site (the only one when `siteId` is absent) with its name, devices and tree. */
  hierarchy(siteId: string | undefined, signal: AbortSignal): Promise<HierarchySnapshot>;
}

/**
 * Everything the six templates may call, the single data-port type they take (B5.4e implements it once, on the
 * existing services, which the templates never edit). Every method takes the runner's `signal` as its last
 * argument and must stop work when it aborts.
 */
export type ReportDataPorts = ScopePorts & {
  /** The call `GET /energy/nodes` makes. */
  nodeEnergy(
    q: { siteId: string; tagKey: string; from: Date; to: Date; grain: EnergyGrain },
    signal: AbortSignal,
  ): Promise<NodeEnergy>;
  /**
   * One meter's energy: the call `GET /energy/nodes` makes with `deviceId=` and `COST_ENERGY_TAG`
   * (`NodeEnergyService.nodeEnergy`), in the style of `CostService.hourlyEnergy`. A meter without a kWh counter
   * (404/400 from the service) is not an error: the adapter returns `device: null` and a warning for it.
   */
  deviceEnergy(
    q: { siteId: string; deviceId: string; from: Date; to: Date; grain: EnergyGrain },
    signal: AbortSignal,
  ): Promise<{ device: NodeEnergyDevice | null; warnings: string[]; reason?: MissingReason }>;
  /**
   * The time with data the Energy Usage average divides by (`EnergyAverageService.average`, B-1): the selected meters'
   * hours counted in production days, months or hours up to `now`. Epoch milliseconds in, the basis out.
   */
  energyAverage(
    q: {
      siteId: string;
      deviceIds: string[];
      from: number;
      to: number;
      unit: AverageUnit;
      now: number;
    },
    signal: AbortSignal,
  ): Promise<AverageBasis>;
  /** Stats of one device's analog tags over [from, to): the maximum with its time (`StatsService.stats`). */
  stats(
    deviceId: string,
    keys: string[],
    from: Date,
    to: Date,
    signal: AbortSignal,
  ): Promise<{ stats: PortStatEntry[] }>;
  /**
   * `stats` for many devices and windows in one call (`StatsService.bucketMax`): the maximum with its time of each
   * demand key, per `[device][window]`, equal to what `stats(device, keys, from, to)` returns for that window. A
   * window without data has a null maximum, a device or key that does not exist has no entry.
   */
  bucketPeaks(
    q: { deviceIds: string[]; keys: string[]; windows: { from: Date; to: Date }[] },
    signal: AbortSignal,
  ): Promise<PortStatEntry[][][]>;
  /** `GET /cost` with grain total; empty `nodeIds` is the site total. */
  cost(q: { nodeIds: string[]; from: Date; to: Date }, signal: AbortSignal): Promise<CostResponse>;
  /** Site settings: contract MDI, emission factor, PF minimum and MDI warning level (null = not set). */
  siteSettings(
    siteId: string,
    signal: AbortSignal,
  ): Promise<{
    contractMdiKw: number | null;
    emissionFactorKgPerKwh: number | null;
    pfAlarmMin?: number | null;
    mdiAlarmPct?: number | null;
  }>;
  /** `DataHealthService.summary` for the site: every device that has analog tags. `to` is never in the future. */
  availability(
    q: { siteId: string; from: Date; to: Date },
    signal: AbortSignal,
  ): Promise<AvailabilityRow[]>;
  liveStatus(siteId: string, signal: AbortSignal): Promise<DeviceLiveStatus[]>;
  /**
   * One page of `AlarmInstanceRepository.list(siteId, { view: 'all', shelved: 'include', startedFrom: from,
   * startedTo: to, deviceIds?, limit, after })`, newest first by start (`started_at`, `id`). `from` is inclusive
   * and `to` exclusive, so the pages hold exactly the alarms that started in the period. `from`/`to` map to
   * `startedFrom`/`startedTo`, never to the last-pick-up `from`/`to` filter.
   */
  alarmPage(
    q: { siteId: string; from: Date; to: Date; deviceIds?: string[]; after: unknown },
    signal: AbortSignal,
  ): Promise<AlarmPage>;
};

/**
 * The port's snapshot from `HierarchyService.get` and the site's device list: every disabled device that is not
 * placed is added to `retired` with `nodeId: ''` (the service lists retired meters only when they are placed).
 */
export function hierarchySnapshot(
  h: HierarchyResponse,
  siteName: string,
  devices: readonly DeviceRef[],
): HierarchySnapshot {
  const listed = new Set(h.retired.map((r) => r.id));
  const placed = new Set(h.nodes.map((n) => n.deviceId).filter((d): d is string => !!d));
  const unplacedRetired = devices
    .filter((d) => !d.enabled && !placed.has(d.id) && !listed.has(d.id))
    .map((d): HierarchyRetiredDevice => ({
      id: d.id,
      name: d.name,
      enabled: false,
      nodeId: '',
      retiredAt: d.retiredAt ? new Date(d.retiredAt).toISOString() : null,
    }));
  return {
    siteId: h.siteId,
    siteName,
    nodes: h.nodes,
    retired: [...h.retired, ...unplacedRetired],
    unassigned: h.unassigned,
    devices: [...devices],
  };
}

/**
 * The snapshot as one report window sees it (OD-05, C-4). A placed retired meter that counts for any part of
 * `[from, to)` (its retirement date is after the window start) is moved back to live, so every scope rule of the
 * template treats it as a normal meter; the energy and stats reads then stop at the retirement date. A retired meter
 * with no known date, one retired before the window, and one that is not placed in the tree stay retired.
 */
export function snapshotForWindow(
  snap: HierarchySnapshot,
  from: Date | number,
  to: Date | number,
): HierarchySnapshot {
  const counted = new Set(
    snap.retired
      .filter((r) => r.nodeId !== '' && retirementShare(r, from, to).counts)
      .map((r) => r.id),
  );
  const retiredBefore = snap.retired
    .filter((r) => r.nodeId !== '' && !counted.has(r.id) && !!r.retiredAt)
    .map((r) => r.id);
  if (counted.size === 0) return retiredBefore.length === 0 ? snap : { ...snap, retiredBefore };
  const countedUntil: Record<string, number> = { ...snap.countedUntil };
  for (const r of snap.retired) {
    if (counted.has(r.id) && r.retiredAt) countedUntil[r.id] = Date.parse(r.retiredAt);
  }
  return {
    ...snap,
    countedUntil,
    retiredBefore,
    retired: snap.retired.filter((r) => !counted.has(r.id)),
    devices: snap.devices.map((d) => (counted.has(d.id) ? { ...d, enabled: true } : d)),
  };
}

const toError = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)));

const abortError = (signal: AbortSignal): Error => {
  try {
    throwIfAborted(signal);
  } catch (e) {
    return toError(e);
  }
  return new ReportError('The report was stopped.');
};

/**
 * Runs one query so the report stops at once when the run is aborted, even if the port cannot cancel its own
 * work. The port still receives the signal (cancel the DB call); this only guarantees a prompt rejection.
 */
export function abortable<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    const done = (): void => signal.removeEventListener('abort', onAbort);
    let p: Promise<T>;
    try {
      p = run();
    } catch (e) {
      done();
      reject(toError(e));
      return;
    }
    p.then(
      (v) => {
        done();
        resolve(v);
      },
      (e: unknown) => {
        done();
        reject(toError(e));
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
  if (!(limit >= 1)) throw new Error('mapLimit needs a limit of at least 1.');
  let next = 0;
  let failed = false;
  const worker = async (): Promise<void> => {
    for (;;) {
      throwIfAborted(signal);
      if (failed) return;
      const i = next++;
      if (i >= items.length) return;
      try {
        out[i] = await fn(items[i]!);
      } catch (e) {
        failed = true;
        throw e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// ---------------------------------------------------------------------------------------------- formatting

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number): string => String(n).padStart(2, '0');
const DAY = 86_400_000;

export const round = (n: number, dp: number): number => {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
};

/** A cell string within the contract's limit. */
export const clip = (s: string, n = 200): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

/** A part as a percentage of the total (full precision); null for no data or a total that is zero or negative. */
export function sharePct(part: number | null, total: number | null): number | null {
  if (part === null || total === null || !(total > 0)) return null;
  return (100 * part) / total;
}

/** Trailing buckets with no value are not rows (the period has not produced data yet). */
export function trimTrailingEmpty<T>(items: T[], has: (x: T) => boolean): T[] {
  let n = items.length;
  while (n > 0 && !has(items[n - 1]!)) n--;
  return n === items.length ? items : items.slice(0, n);
}

/** "09 Dec 2026" in site time. */
export function siteDateText(ms: number): string {
  const p = siteParts(ms);
  return `${p2(p.d)} ${MON[p.m]} ${p.y}`;
}

const siteMinute = (ms: number): number => new Date(ms + SITE_OFFSET_MS).getUTCMinutes();

/** "09 Dec 2026 14:05" in site time. */
export function siteDateTimeText(ms: number): string {
  return `${siteDateText(ms)} ${p2(siteParts(ms).h)}:${p2(siteMinute(ms))}`;
}

/** "04 Nov 14:35" in site time, without the year: when a peak happened. */
export function dateTimeLabel(ms: number): string {
  const p = siteParts(ms);
  return `${p2(p.d)} ${MON[p.m]} ${p2(p.h)}:${p2(siteMinute(ms))}`;
}

/**
 * "03 Dec 2026", "04 Nov 2026 to 03 Dec 2026" for a range between midnights (end exclusive), and with times
 * ("01 Dec 2026 06:00 to 08 Dec 2026 06:00") for a range cut on the production day (web `rangeText`).
 */
export const rangeText = reportRangeText;

export const rollupLabel = (g: PeriodGrain): string =>
  g === 'hour' ? 'Hourly' : g === 'day' ? 'Daily' : 'Monthly';

/** Bucket label of the tables and charts, as the web document shows it: "09:00", "04 Nov", "Nov". */
export function bucketLabel(
  ms: number,
  grain: PeriodGrain,
  o: { multiDay?: boolean; multiYear?: boolean } = {},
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
    : dropMinusZero(
        v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp }),
      );

// ---------------------------------------------------------------------------------------------- the period

export interface ReportWindow {
  /** Epoch ms, inclusive. */
  from: number;
  /** Epoch ms, exclusive (may be in the future while the period runs). */
  to: number;
  grain: PeriodGrain;
  /** Set when the requested rollup was replaced (hourly over more than 7 days). */
  notice: string | null;
  /**
   * The notes of a production window too long to be cut on the production day; empty otherwise. Templates that do
   * not print all of `notes` print these.
   */
  longPeriodNotes: string[];
  /** Bucket starts. The first bucket is the one that contains `from` (a partial first month is kept). */
  buckets: number[];
  labels: string[];
  /** "01 Dec 2026 to 03 Dec 2026 (Pakistan Time)", with times on the production day ("01 Dec 2026 06:00 to 08 Dec 2026 06:00"). */
  periodText: string;
  rollupText: string;
  notes: string[];
  /**
   * The site calendar when the window is cut on the production day (F-1c): its day and month buckets are production
   * days and months, so the energy of a bucket is added up from hours (`energyReadGrain`, `shapeEnergy`).
   */
  production: PeriodCut | null;
}

/**
 * The period of a report, in site time (PKT), the same for all six templates. A running period stops at the end
 * of the running day (the web `clampToToday`, which the energy parity test pins). Always uses the request's `rollup`.
 * The bucket list is built here and never from `estimateReportRows`, which drops a partial first month.
 *
 * `cut` is the site's production calendar (F-1c). A window that starts on a production-day start (a day, week or month
 * preset, or the range the web app sends for one) is cut on the production day; every other window, and the Demand
 * (MDI) report, is cut at site midnight as before.
 */
export function reportWindow(
  params: ReportParams,
  now: number,
  cut?: PeriodCut | null,
): ReportWindow {
  const raw = reportRawRange(params, now, cut);
  if (
    params.period === 'custom' &&
    (!Number.isFinite(raw.from) || !Number.isFinite(raw.to) || raw.to <= raw.from)
  )
    throw new ReportError('Choose a valid start and end for the custom range.');
  const { from, to, production, tooLongForProduction } = reportPeriodWindow(params, now, cut);
  if (production && periodNeedsSubHourData(production, from, to))
    throw new ReportError(SUB_HOUR_DAY_START_MESSAGE);
  const r = reportRollup(from, to, params.rollup);
  const grain = r.rollup;
  const { first, starts: buckets } = reportBucketStarts(from, to, grain, production);
  const multiDay = grain === 'hour' && to - from > DAY;
  const multiYear = grain === 'month' && siteParts(from).y !== siteParts(to - 1).y;
  const labels = buckets.map((t) => bucketLabel(t, grain, { multiDay, multiYear }));
  const notes: string[] = [];
  if (r.notice) notes.push(r.notice);
  const longPeriodNotes: string[] = [];
  if (tooLongForProduction)
    longPeriodNotes.push(
      'This period is longer than 62 days, so its days and months are cut at midnight, not on the production day.',
    );
  if (first !== from) {
    const partial = 'The first period is partial: it starts inside the period.';
    if (tooLongForProduction) longPeriodNotes.push(partial);
    else notes.push(partial);
  }
  notes.push(...longPeriodNotes);
  const a = siteDateText(from);
  const b = siteDateText(to - 1);
  return {
    from,
    to,
    grain,
    notice: r.notice,
    buckets,
    labels,
    longPeriodNotes,
    // a window that starts at a day start shows its times, also when it is too long to be cut on it
    periodText:
      production || tooLongForProduction
        ? `${reportRangeText(from, to)} (Pakistan Time)`
        : `${a === b ? a : `${a} to ${b}`} (Pakistan Time)`,
    rollupText: rollupLabel(grain),
    notes,
    production,
  };
}

/**
 * `reportWindow` with the site's production calendar read through the ports (F-1c). A port set without
 * `productionCut`, or a template that keeps midnight (Demand), gives the midnight window of old.
 */
export async function reportWindowFor(
  ports: ReportPorts,
  params: ReportParams,
  now: number,
  signal: AbortSignal,
): Promise<ReportWindow> {
  const cut =
    reportUsesProductionDay(params.template) && ports.productionCut
      ? await abortable(signal, () => ports.productionCut!(params.siteId, signal))
      : null;
  return reportWindow(params, now, cut);
}

/** Adds the line under the period when this report's days run from midnight and the dashboards' days do not. */
export async function withPeriodNote(
  model: ReportModel,
  ports: ReportPorts,
  params: ReportParams,
  signal: AbortSignal,
  now: number = Date.now(),
): Promise<ReportModel> {
  if (!reportUsesProductionDay(params.template) || !ports.productionCut) return model;
  const cut = await abortable(signal, () => ports.productionCut!(params.siteId, signal));
  const w = reportPeriodWindow(params, now, cut);
  const note = reportMidnightNote(params.period, w.from, w.to, cut, now);
  return note ? { ...model, meta: { ...model.meta, periodNote: note } } : model;
}

/**
 * The held-reading lines of a report (C-1): the meters its figures are made from, over its period. A list that
 * cannot be read is said in the report; it never stops the report.
 */
export async function heldNotesFor(
  ports: ReportPorts,
  deviceIds: readonly string[],
  tagKeys: readonly string[],
  win: { from: number; to: number },
  signal: AbortSignal,
): Promise<string[]> {
  if (!ports.heldNotes || deviceIds.length === 0) return [];
  // under its own limit: a check that hangs is said in the report instead of stopping the whole report
  try {
    return await withHeldCheckLimit(signal, (limit) =>
      ports.heldNotes!({ deviceIds, tagKeys, from: win.from, to: win.to }, limit),
    );
  } catch (e) {
    if (signal.aborted) throw e;
    new Logger('Reports').error(`held energy readings could not be read: ${toError(e).message}`);
    return [HELD_NOTE_FAILED];
  }
}

/**
 * The grain the energy service is asked for: a production window's days and months are not site-midnight days and
 * months, so they are read as hours and added up (`shapeEnergy`). Every other window is read at its own grain.
 */
export const energyReadGrain = (w: Pick<ReportWindow, 'grain' | 'production'>): EnergyGrain =>
  w.production && w.grain !== 'hour' ? 'hour' : w.grain;

/** Adds hour series up into the window's production days or months; other windows pass through. */
export function shapeEnergy(
  w: Pick<ReportWindow, 'grain' | 'production'>,
  d: NodeEnergy,
): NodeEnergy {
  if (!w.production || w.grain === 'hour') return d;
  const series = rebucketManyToProductionPeriods(
    d.devices.map((x) => x.series),
    w.production,
    w.grain,
  );
  return { ...d, grain: w.grain, devices: d.devices.map((x, i) => ({ ...x, series: series[i]! })) };
}

/** `shapeEnergy` for one meter's answer. */
export function shapeDevice(
  w: Pick<ReportWindow, 'grain' | 'production'>,
  d: NodeEnergyDevice | null,
): NodeEnergyDevice | null {
  if (!d || !w.production || w.grain === 'hour') return d;
  return { ...d, series: rebucketManyToProductionPeriods([d.series], w.production, w.grain)[0]! };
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

export const UNASSIGNED_PREFIX = 'unassigned:';
export const RETIRED_NOT_COUNTED = 'Retired meter: not counted in totals';
export const OVERLAP_NOTE =
  'Some selected meters are already included in a parent total and were counted once.';

/** The retired rule, one place: a meter is retired when the port lists it as retired or its device is disabled. */
export const retiredSet = (snap: HierarchySnapshot): Set<string> =>
  new Set([
    ...snap.retired.map((r) => r.id),
    ...snap.devices.filter((d) => !d.enabled).map((d) => d.id),
  ]);

const retiredList = (snap: HierarchySnapshot): { id: string }[] =>
  [...retiredSet(snap)].map((id) => ({ id }));

/**
 * The validation rule, one place: every selected node and meter must exist in this site (never trust the
 * request). Unknown ids are a user-safe `ReportError`.
 */
export function assertKnownSources(snap: HierarchySnapshot, sources: readonly SourceRef[]): void {
  const nodeIds = new Set(snap.nodes.map((n) => n.id));
  const deviceIds = new Set<string>([
    ...snap.devices.map((d) => d.id),
    ...snap.unassigned.map((d) => d.id),
    ...snap.retired.map((d) => d.id),
    ...snap.nodes.map((n) => n.deviceId).filter((d): d is string => !!d),
  ]);
  for (const s of sources) {
    if (s.kind === 'node' && !nodeIds.has(s.id))
      throw new ReportError('A selected node no longer exists.');
    if (s.kind === 'device' && !deviceIds.has(s.id))
      throw new ReportError('A selected meter no longer exists.');
  }
}

/**
 * Validated, de-duplicated selection: a node id, or for a meter the node that holds it; a meter that is not
 * placed is `unassigned:<device>`.
 */
export function requestedIds(snap: HierarchySnapshot, sources: readonly SourceRef[]): string[] {
  assertKnownSources(snap, sources);
  const nodeOf = new Map<string, string>();
  for (const n of snap.nodes)
    if (n.deviceId && !nodeOf.has(n.deviceId)) nodeOf.set(n.deviceId, n.id);
  return [
    ...new Set(
      sources.map((s) =>
        s.kind === 'node' ? s.id : (nodeOf.get(s.id) ?? `${UNASSIGNED_PREFIX}${s.id}`),
      ),
    ),
  ];
}

/**
 * The sole-retired rule, one place (owner decision 2026-12-08). The explicit selection is `requestedIds` (each
 * meter once, however it was picked). When it is exactly one id and that id is a meter (a meter node, or
 * `unassigned:<id>`) that is retired, the meter shows its own history with a note; in any other selection it is
 * never counted, and an area whose only meter is retired is simply empty. Returns that meter, or undefined.
 */
export function soleRetiredDevice(
  snap: HierarchySnapshot,
  retired: ReadonlySet<string>,
  requested: readonly string[],
): string | undefined {
  const id = requested.length === 1 ? requested[0] : undefined;
  if (id === undefined) return undefined;
  const dev = id.startsWith(UNASSIGNED_PREFIX)
    ? id.slice(UNASSIGNED_PREFIX.length)
    : (() => {
        const n = snap.nodes.find((x) => x.id === id);
        return n?.kind === 'meter' ? (n.deviceId ?? undefined) : undefined;
      })();
  return dev !== undefined && retired.has(dev) ? dev : undefined;
}

const asPartNote = (name: string): string => `${name} is counted as part of its place.`;
/** The line of a source that is a retired meter in a mix. */
export const excludedNote = (s: { label: string; asPart?: boolean }): string =>
  s.asPart ? asPartNote(s.label) : `${s.label}: ${RETIRED_NOT_COUNTED}.`;
const soleRetiredNote = (name: string, before = false): string =>
  before ? `${name}: ${RETIRED_NOT_COUNTED}.` : `${name} is retired; showing its own data.`;

function sourceNames(
  snap: HierarchySnapshot,
  sources: readonly SourceRef[],
  empty: string,
): string {
  if (sources.length === 0) return empty;
  const nodeName = new Map(snap.nodes.map((n) => [n.id, n.name]));
  const devName = new Map(snap.devices.map((d) => [d.id, d.name]));
  const nodeOf = new Map<string, string>();
  for (const n of snap.nodes)
    if (n.deviceId && !nodeOf.has(n.deviceId)) nodeOf.set(n.deviceId, n.id);
  const seen = new Set<string>();
  return sources
    .filter((s) => {
      // The same meter picked twice (as a node and as a device) is named once.
      const key = s.kind === 'node' ? s.id : (nodeOf.get(s.id) ?? `${UNASSIGNED_PREFIX}${s.id}`);
      return !seen.has(key) && !!seen.add(key);
    })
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
  assertKnownSources(snap, sources);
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
      ids.add(s.id);
      continue;
    }
    const stack = [byNode.get(s.id) as HierarchyNode];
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
  const only = soleRetiredDevice(snap, allRetired, requestedIds(snap, sources));
  if (only !== undefined) {
    const d = byDevice.get(only) ?? { id: only, name: only, enabled: false };
    active = [d];
    retiredIds = [];
    notes.push(soleRetiredNote(d.name, !!snap.retiredBefore?.includes(only)));
  } else if (sources.length > 0 && retiredIds.length > 0) {
    const counted = new Set(active.map((d) => d.id));
    const part = retiredIds.filter((id) => counted.has(snap.partOf?.get(id) ?? ''));
    for (const id of part) notes.push(asPartNote(byDevice.get(id)?.name ?? id));
    const n = retiredIds.length - part.length;
    if (n > 0)
      notes.push(
        `${n} retired meter${n === 1 ? '' : 's'} in the selection ${n === 1 ? 'was' : 'were'} left out.`,
      );
  }
  return {
    active,
    retiredIds,
    allRetired,
    sourcesText: sourceNames(snap, sources, 'All active meters'),
    notes,
  };
}

/**
 * A kWh report follows the screens: where an incomer is missing it shows the feeders' sum, with this note (owner
 * decision 2026-12-26). `ids`: the selected nodes; none = the site.
 */
export function feederNotes(snap: HierarchySnapshot, ids: readonly string[]): string[] {
  const out = retiredSet(snap);
  const roots = ids.length > 0 ? ids : [null];
  // only the incomers behind these figures: an area below an incomer in service is part of that incomer's reading
  const names = roots
    .flatMap((id) => missingIncomers(snap.nodes, id, out))
    .map((m) => snap.nodes.find((n) => n.id === m.parentId)?.name ?? m.name);
  return [...new Set(names)].map(fromFeedersNote);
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
  const requested = requestedIds(snap, sources);
  const nodeIds = requested.filter((id) => !id.startsWith(UNASSIGNED_PREFIX));
  const unplaced = requested
    .filter((id) => id.startsWith(UNASSIGNED_PREFIX))
    .map((id) => id.slice(UNASSIGNED_PREFIX.length));
  const notes: string[] = [];
  let picked: string[] = [];
  if (sources.length === 0 || nodeIds.length > 0) {
    const sel = resolveCostDevices(snap.nodes, retiredList(snap), nodeIds);
    if (sel.unknownIds.length > 0) throw new ReportError('A selected node no longer exists.');
    if (sel.droppedIds.length > 0) notes.push(OVERLAP_NOTE);
    picked = sel.deviceIds;
    // A node with no active meter below it adds nothing: say so, so the dashes are explained.
    const dropped = new Set(sel.droppedIds);
    for (const id of nodeIds) {
      if (dropped.has(id) || snap.nodes.every((n) => n.id !== id)) continue;
      if (resolveCostDevices(snap.nodes, retiredList(snap), [id]).deviceIds.length > 0) continue;
      const name = snap.nodes.find((n) => n.id === id)?.name ?? id;
      notes.push(`${name}: no meters below it, so it has no data.`);
    }
  }
  const all = [...new Set([...picked, ...unplaced])];
  const sole = soleRetiredDevice(snap, allRetired, requested);
  if (sole !== undefined) {
    const name = snap.devices.find((d) => d.id === sole)?.name ?? sole;
    notes.push(soleRetiredNote(name, !!snap.retiredBefore?.includes(sole)));
    return { deviceIds: all, sourcesText: sourceNames(snap, sources, 'Site total'), notes };
  }
  const deviceIds = all.filter((id) => !allRetired.has(id));
  notes.push(...feederNotes(snap, nodeIds));
  const left = [
    ...new Set([
      ...all.filter((id) => allRetired.has(id)),
      ...sources.filter((s) => s.kind === 'device' && allRetired.has(s.id)).map((s) => s.id),
    ]),
  ];
  // an old meter picked together with its place is not left out: it is in the place's figures
  const part = left.filter((id) => deviceIds.includes(snap.partOf?.get(id) ?? ''));
  for (const id of part) notes.push(asPartNote(snap.devices.find((d) => d.id === id)?.name ?? id));
  const dropped = left.length - part.length;
  if (dropped > 0)
    notes.push(`${dropped} retired meter${dropped === 1 ? ' is' : 's are'} not counted.`);
  return { deviceIds, sourcesText: sourceNames(snap, sources, 'Site total'), notes };
}

// ---------------------------------------------------------------------------------------------- per-source scope

export type ScopeMode = 'device' | 'total' | 'sum' | 'empty';

export interface ScopeSource {
  selectionId: string;
  label: string;
  mode: ScopeMode;
  /** Devices to read, de-duplicated, in tree order. */
  deviceIds: string[];
  meterCount: number;
  /** Retired meters among `deviceIds`; only a selection of exactly one retired meter reads one. */
  retiredDeviceIds: string[];
  /** Every retired meter of the source was retired before the window starts (a dated retirement): not counted. */
  retiredBeforeWindow?: boolean;
  retiredExcluded?: boolean;
  /** An old meter picked together with its place: no figure of its own, it is in the place's. */
  asPart?: boolean;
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

/** The sources of an energy-type report (Energy Usage, Demand / MDI, Power Factor), one per selected node or meter. */
export function resolveScope(snap: HierarchySnapshot, refs: readonly SourceRef[]): Scope {
  const nodes = snap.nodes;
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
  const retired = retiredSet(snap);
  const deviceNames = new Map<string, string>();
  for (const d of [...snap.unassigned, ...snap.retired]) deviceNames.set(d.id, d.name);
  for (const n of nodes) if (n.deviceId) deviceNames.set(n.deviceId, n.name);
  const unassignedNames = new Map(snap.unassigned.map((d) => [d.id, d.name]));

  const requested = requestedIds(snap, refs);
  const known = requested.filter((id) => byId.has(id));
  const dropped = new Set(
    known.length > 0 ? resolveCostDevices(nodes, retiredList(snap), known).droppedIds : [],
  );
  const selection = requested.length === 0 ? [root.id] : requested.filter((id) => !dropped.has(id));
  const overlap = requested.length > 0 && selection.length < requested.length;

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
      mode: deviceIds.length === 0 ? 'empty' : mode,
      deviceIds,
      meterCount: deviceIds.length,
      retiredDeviceIds: deviceIds.filter((d) => retired.has(d)),
      retiredBeforeWindow:
        deviceIds.some((d) => retired.has(d)) &&
        deviceIds.filter((d) => retired.has(d)).every((d) => !!snap.retiredBefore?.includes(d)),
      ...extra,
    };
  };

  const sources = selection.map((id): ScopeSource => {
    const isUnassigned = id.startsWith(UNASSIGNED_PREFIX);
    const node = isUnassigned ? undefined : byId.get(id);
    const dev = isUnassigned ? id.slice(UNASSIGNED_PREFIX.length) : node?.deviceId;
    const name = isUnassigned ? (deviceNames.get(dev as string) ?? (dev as string)) : node!.name;
    if (dev && (isUnassigned || node!.kind === 'meter') && retired.has(dev)) {
      // A retired meter alone shows its own history; in a mix it adds nothing.
      if (soleRetiredDevice(snap, retired, requested) === dev)
        return make(id, name, 'device', [dev]);
      return make(id, name, 'empty', [], { retiredExcluded: true });
    }
    if (isUnassigned)
      return make(id, unassignedNames.get(dev as string) ?? name, 'device', [dev as string]);
    const ids = resolveCostDevices(nodes, retiredList(snap), [id]).deviceIds;
    return make(id, node!.name, modeOf(byId, children, retired, id), ids);
  });

  const counted = new Set(sources.flatMap((s) => s.deviceIds));
  for (const s of sources) {
    if (!s.retiredExcluded) continue;
    const dev = s.selectionId.startsWith(UNASSIGNED_PREFIX)
      ? s.selectionId.slice(UNASSIGNED_PREFIX.length)
      : byId.get(s.selectionId)?.deviceId;
    if (dev && counted.has(snap.partOf?.get(dev) ?? '')) s.asPart = true;
  }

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
    if (s.mode === 'empty')
      out.push(
        s.retiredExcluded ? excludedNote(s) : `${s.label}: no meters below it, so it has no data.`,
      );
    if (s.retiredDeviceIds.length > 0)
      out.push(
        s.retiredBeforeWindow
          ? `${s.label}: ${RETIRED_NOT_COUNTED}.`
          : `${s.label}: retired meter, showing its own history (not counted in any total).`,
      );
  }
  if (scope.overlap) out.push(OVERLAP_NOTE);
  return out;
}

/** Text of the sources line of an energy-type model: labels joined, clipped to the contract's length. */
export function scopeSourcesText(scope: Scope): string {
  const t = scope.sources.map((s) => s.label).join(', ');
  return t.length <= 1000 ? t : `${scope.sources.length} sources`;
}
