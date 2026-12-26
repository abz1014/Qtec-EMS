/** Pure data mapping of the operations gadgets. Missing data stays null and is never drawn or summed as 0. */
import {
  isIncomplete,
  QUANTITY_KEYS,
  LIMIT_DEFAULTS,
  SITE_OFFSET_MS,
  phaseUnbalancePct,
  siteParts,
  thdCurrent,
  thdVoltage,
  type AlarmDto,
  type BalanceBucket,
  type EnergyBalance,
  type MeterCoverage,
  type SiteLimits,
  type EventItem,
  type TrendBatchResponse,
} from '@qtech-ems/contracts';
import { noDataText } from '@/design';
import { isHousekeeping, kindMeta } from '@/features/events/model';
import { isCountedAd3 } from '@/shared/alarms/counts';
import { isThdReported } from '@/shared/metrics/thd';

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number) => String(n).padStart(2, '0');

/**
 * Example limits of the mockup (`EMS.config.limits`). They are configuration, not measurements; a gadget
 * option (`QuantityTrendOptions.limit`) overrides the one that applies.
 */
export const LIMITS = {
  vUnbPct: LIMIT_DEFAULTS.vUnbalanceAlarmPct,
  iUnbPct: LIMIT_DEFAULTS.iUnbalanceAlarmPct,
  pf: LIMIT_DEFAULTS.pfAlarmMin,
  hzTol: LIMIT_DEFAULTS.freqWarnHz,
  vThdPct: 8,
  mdiWarn: 0.85,
  mdiCrit: 0.9,
  dqOk: 99,
  dqWarn: 95,
} as const;

/** "5 Dec 14:00" (hourly points) or "5 Dec" (daily points), in site time. */
export function pointLabel(ts: number, resolution: '1m' | '1h' | '1d'): string {
  const p = siteParts(ts);
  const day = `${p.d} ${MONTHS[p.m]}`;
  if (resolution === '1d') return day;
  const mi = Math.floor((ts + SITE_OFFSET_MS) / 60_000) % 60;
  return `${day} ${p2(p.h)}:${p2(mi)}`;
}

/** "05 Dec 14:00": the mockup's event time (day padded), in site time. */
export const eventTimeLabel = (ts: number): string =>
  pointLabel(ts, '1m').replace(/^(\d) /, '0$1 ');

/** "45 min" or "2 h 5 min". */
export function fmtDuration(ms: number): string {
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** Power factor from active and reactive energy of the same window (energy-weighted); null when unknown. */
export function pfOfEnergy(kwh: number | null, kvarh: number | null): number | null {
  if (kwh === null || kvarh === null || !(kwh || kvarh)) return null;
  return kwh / Math.sqrt(kwh * kwh + kvarh * kvarh);
}

/* ---------- trend points ---------- */

type TrendSeries = TrendBatchResponse['series'][number];
type TPoint = TrendSeries['points'][number];

const good = (p: TPoint, f: 'avg' | 'min' | 'max' = 'avg'): number | null => {
  const v = p[f];
  return p.nGood > 0 && v !== null && Number.isFinite(v) ? v : null;
};

/** Hourly bins of a series over [from, to): average of the averages and the highest max of each site hour. */
export function hourBins(
  points: readonly TPoint[],
  from: number,
  count: number,
): { avg: (number | null)[]; max: (number | null)[] } {
  const sum = new Array<number>(count).fill(0);
  const n = new Array<number>(count).fill(0);
  const max = new Array<number | null>(count).fill(null);
  for (const p of points) {
    const i = Math.floor((Date.parse(p.ts) - from) / HOUR);
    if (i < 0 || i >= count) continue;
    const a = good(p);
    if (a === null) continue;
    sum[i]! += a;
    n[i]! += 1;
    const m = good(p, 'max') ?? a;
    max[i] = max[i] === null ? m : Math.max(max[i]!, m);
  }
  return {
    avg: sum.map((s, i) => (n[i]! > 0 ? s / n[i]! : null)),
    max,
  };
}

/** The highest point (and its time) of a series; null when there is no good point. */
export function peakOf(points: readonly TPoint[]): { v: number; at: number } | null {
  let best: { v: number; at: number } | null = null;
  for (const p of points) {
    const v = good(p, 'max') ?? good(p);
    if (v !== null && (best === null || v > best.v)) best = { v, at: Date.parse(p.ts) };
  }
  return best;
}

/* ---------- 24 h load profile ---------- */

export interface ProfileModel {
  labels: string[];
  load: (number | null)[];
  peak: (number | null)[];
  previous: (number | null)[];
  /** Highest value drawn (hourly peak or the limit), for the axis. */
  top: number;
}

/**
 * Hourly bins of the meters a gadget reads, added together per hour (power is additive). One meter: its own
 * average and highest reading. Several (a node without a total meter, e.g. two transformers): the sum of the
 * hourly averages, which is also the peak, since maxima of different meters are not simultaneous. An hour a
 * meter has no good reading for is null for the whole sum (a partial sum would read as a real, lower load).
 */
export function sumHourBins(
  perDevice: readonly (readonly TPoint[])[],
  from: number,
): { avg: (number | null)[]; max: (number | null)[] } {
  const bins = perDevice.map((pts) => hourBins(pts, from, 24));
  if (bins.length === 0) return { avg: new Array(24).fill(null), max: new Array(24).fill(null) };
  if (bins.length === 1) return bins[0]!;
  const avg = Array.from({ length: 24 }, (_, h) => {
    let sum = 0;
    for (const b of bins) {
      const v = b.avg[h];
      if (v === null || v === undefined) return null;
      sum += v;
    }
    return sum;
  });
  return { avg, max: avg };
}

/** Hour bins of the day starting at `from` (current, hourly peak) and of the same hours a day earlier. */
export function buildProfile(
  current: readonly (readonly TPoint[])[],
  previous: readonly (readonly TPoint[])[],
  from: number,
  mdi: number | null,
): ProfileModel {
  const c = sumHourBins(current, from);
  const p = sumHourBins(previous, from - DAY);
  const peaks = c.max.filter((v): v is number => v !== null);
  return {
    labels: Array.from({ length: 24 }, (_, i) => `${p2(siteParts(from + i * HOUR).h)}:00`),
    load: c.avg,
    peak: c.max,
    previous: p.avg,
    top: Math.max(mdi ?? 0, ...peaks, 0),
  };
}

/** Axis maximum the mockup uses: 10 % above the highest value, rounded up to 100. */
export const profileAxisMax = (top: number): number => Math.ceil((top * 1.1) / 100) * 100 || 100;

/* ---------- quantity trends ---------- */

export type Quantity = 'v_unbalance' | 'i_unbalance' | 'pf' | 'freq' | 'thd';

export const QUANTITY_TAGS: Record<Exclude<Quantity, 'thd'>, string> = {
  v_unbalance: '~v_unbalance',
  i_unbalance: '~i_unbalance',
  pf: 'pf_total',
  freq: 'freq',
};

/** Tag keys read for THD: every voltage and current THD tag, so the quantity rules can fall back. */
export const THD_TAGS: readonly string[] = [...QUANTITY_KEYS.thd_v, ...QUANTITY_KEYS.thd_i];

export interface QLine {
  name: string;
  data: (number | null)[];
  dashed?: boolean;
}
export interface QuantityModel {
  categories: string[];
  lines: QLine[];
  unit: string;
  yName: string;
  yAxis: Record<string, number>;
  /** Resolution the API answered at. */
  resolution: '1m' | '1h' | '1d';
  /** Computed-series note from the API, when it sent one. */
  note: string | null;
}

const limitLine = (name: string, n: number, v: number): QLine => ({
  name,
  data: new Array<number | null>(n).fill(v),
  dashed: true,
});

const byTs = (s: TrendSeries) => new Map(s.points.map((p) => [Date.parse(p.ts), good(p)]));

/**
 * One line per device for unbalance, power factor and frequency (intensive quantities: never summed across
 * meters). `names` maps series index to the line name.
 */
export function buildQuantity(
  kind: Exclude<Quantity, 'thd'>,
  res: TrendBatchResponse,
  names: readonly string[],
  limit?: number,
  /** "Limits and targets" of the site: used where the card sets no limit of its own. */
  site?: Partial<SiteLimits>,
): QuantityModel {
  const live = res.series.filter((s) => !s.error);
  const axis = live[0]?.points.map((p) => Date.parse(p.ts)) ?? [];
  const categories = axis.map((t) => pointLabel(t, res.resolution));
  const lines: QLine[] = res.series.map((s, i) => {
    const m = byTs(s);
    return { name: names[i] ?? s.tagKey, data: axis.map((t) => m.get(t) ?? null) };
  });
  const n = axis.length;
  const note = live.find((s) => s.note)?.note ?? null;
  const values = lines.flatMap((l) => l.data.filter((v): v is number => v !== null));
  if (kind === 'pf') {
    const min = limit ?? site?.pfAlarmMin ?? LIMITS.pf;
    lines.push(limitLine(`Minimum ${min}`, n, min));
    const lo = values.length ? Math.floor(Math.min(...values) * 20) / 20 : 0.8;
    return {
      categories,
      lines,
      unit: '',
      yName: 'Power factor',
      yAxis: { min: Math.min(lo, min), max: 1 },
      resolution: res.resolution,
      note,
    };
  }
  if (kind === 'freq') {
    const nom =
      site?.freqNominalHz ??
      (values.length
        ? Math.round(values.reduce((a, b) => a + b, 0) / values.length)
        : LIMIT_DEFAULTS.freqNominalHz);
    const tol = limit ?? site?.freqWarnHz ?? LIMITS.hzTol;
    // a tolerance typed into the gadget is the user's own line, not a level of the alarms
    const level = limit === undefined || limit === null ? 'warning limit' : 'limit';
    lines.push(limitLine(`Upper ${level} ${nom + tol}`, n, nom + tol));
    lines.push(limitLine(`Lower ${level} ${nom - tol}`, n, nom - tol));
    return {
      categories,
      lines,
      unit: 'Hz',
      yName: 'Frequency (Hz)',
      yAxis: { min: nom - tol - 0.1, max: nom + tol + 0.1 },
      resolution: res.resolution,
      note,
    };
  }
  const lim =
    limit ??
    (kind === 'i_unbalance'
      ? (site?.iUnbalanceAlarmPct ?? LIMITS.iUnbPct)
      : (site?.vUnbalanceAlarmPct ?? LIMITS.vUnbPct));
  lines.push(limitLine(`Limit ${lim} %`, n, lim));
  return {
    categories,
    lines,
    unit: '%',
    yName: `${kind === 'i_unbalance' ? 'Current' : 'Voltage'} unbalance (%)`,
    yAxis: { min: 0, max: Math.ceil(lim * 1.25) },
    resolution: res.resolution,
    note,
  };
}

export interface ThdModel {
  /** False when the meter reports no THD in the range: the gadget shows "Not measured". */
  measured: boolean;
  quantity: QuantityModel | null;
}

/**
 * THD of one meter (owner rule, DEV-018): voltage and current THD follow the quantity rules of the contracts
 * (`thdVoltage`, `thdCurrent`). A meter without THD tags, or with no good value in the range, is
 * "not measured": no model, never a zero.
 */
export function buildThd(res: TrendBatchResponse, limit?: number): ThdModel {
  const byKey = new Map(res.series.filter((s) => !s.error).map((s) => [s.tagKey, byTs(s)]));
  const first = res.series.find((s) => !s.error);
  const axis = first?.points.map((p) => Date.parse(p.ts)) ?? [];
  const v: (number | null)[] = [];
  const i: (number | null)[] = [];
  for (const t of axis) {
    const rec: Record<string, number | null> = {};
    for (const [k, m] of byKey) rec[k] = m.get(t) ?? null;
    v.push(thdVoltage(rec));
    i.push(thdCurrent(rec));
  }
  if (!isThdReported(v) && !isThdReported(i)) return { measured: false, quantity: null };
  const lim = limit ?? LIMITS.vThdPct;
  const lines: QLine[] = [];
  if (isThdReported(v)) lines.push({ name: 'Voltage THD', data: v });
  if (isThdReported(i)) lines.push({ name: 'Current THD', data: i });
  lines.push(limitLine(`Limit ${lim} %`, axis.length, lim));
  const top = Math.max(lim, ...[...v, ...i].filter((x): x is number => x !== null));
  return {
    measured: true,
    quantity: {
      categories: axis.map((t) => pointLabel(t, res.resolution)),
      lines,
      unit: '%',
      yName: 'THD (%)',
      yAxis: { min: 0, max: Math.ceil(top * 1.25) },
      resolution: res.resolution,
      note: null,
    },
  };
}

export interface ThdMeterModel {
  /** Total harmonic distortion of the meters that report it, one voltage and one current line each. */
  quantity: QuantityModel | null;
  /** Meters (device ids) with no THD in the range: the card says "Not measured" for each. */
  notMeasured: string[];
}

/**
 * THD per meter (DEV-036): every requested meter that reports THD gets its own line(s); the ones that do
 * not are listed in `notMeasured`, never plotted as zero and never dropped. `names` gives the line prefix of
 * each meter; with a single meter the lines read "Voltage THD" / "Current THD" as before.
 */
export function buildThdMeters(
  res: TrendBatchResponse,
  deviceIds: readonly string[],
  names: ReadonlyMap<string, string>,
  limit?: number,
): ThdMeterModel {
  // The time axis is the union of every meter's timestamps (a meter with no points must not blank the rest).
  const axis = [
    ...new Set(
      res.series.filter((s) => !s.error).flatMap((s) => s.points.map((p) => Date.parse(p.ts))),
    ),
  ].sort((a, b) => a - b);
  const lim = limit ?? LIMITS.vThdPct;
  const lines: QLine[] = [];
  const notMeasured: string[] = [];
  const shown: (number | null)[] = [];
  const single = deviceIds.length === 1;
  for (const id of deviceIds) {
    const byKey = new Map(
      res.series.filter((s) => !s.error && s.source.id === id).map((s) => [s.tagKey, byTs(s)]),
    );
    const v: (number | null)[] = [];
    const i: (number | null)[] = [];
    for (const t of axis) {
      const rec: Record<string, number | null> = {};
      for (const [k, m] of byKey) rec[k] = m.get(t) ?? null;
      v.push(thdVoltage(rec));
      i.push(thdCurrent(rec));
    }
    const name = names.get(id) ?? id;
    const prefix = (what: string) => (single ? `${what} THD` : `${name} ${what.toLowerCase()} THD`);
    let any = false;
    if (isThdReported(v)) {
      lines.push({ name: prefix('Voltage'), data: v });
      shown.push(...v);
      any = true;
    }
    if (isThdReported(i)) {
      lines.push({ name: prefix('Current'), data: i });
      shown.push(...i);
      any = true;
    }
    if (!any) notMeasured.push(id);
  }
  if (lines.length === 0) return { quantity: null, notMeasured };
  lines.push(limitLine(`Limit ${lim} %`, axis.length, lim));
  const top = Math.max(lim, ...shown.filter((x): x is number => x !== null));
  return {
    notMeasured,
    quantity: {
      categories: axis.map((t) => pointLabel(t, res.resolution)),
      lines,
      unit: '%',
      yName: 'THD (%)',
      yAxis: { min: 0, max: Math.ceil(top * 1.25) },
      resolution: res.resolution,
      note: null,
    },
  };
}

/** Live unbalance of phase values (voltage `v_an..`, current `i_a..`), null when a phase is missing. */
export const liveUnbalance = (
  values: Record<string, { value: number | null } | undefined>,
  keys: readonly string[],
): number | null => phaseUnbalancePct(keys.map((k) => values[k]?.value));

/* ---------- energy balance ---------- */

export interface BalanceModel {
  labels: string[];
  incomer: (number | null)[];
  children: (number | null)[];
  lossPct: (number | null)[];
  incomerName: string;
  incomerKwh: number | null;
  childrenKwh: number | null;
  lossKwh: number | null;
  lossPctTotal: number | null;
  /** The estimated (gap) part of the incomer and children kWh, and its share of the larger one (answer, 2026-12-18). */
  incomerEstimatedKwh: number | null;
  childrenEstimatedKwh: number | null;
  estimatedPct: number | null;
  /** Meters behind the figures and which have no data (B-2); the loss is a dash when any is missing. */
  coverage: MeterCoverage | null;
}

const dayLabelOf = (ts: number) => {
  const p = siteParts(ts);
  return `${p.d} ${MONTHS[p.m]}`;
};

/** Chart and headline of `GET /nodes/:id/energy-balance` (incomer against the sum of its children). */
export function buildBalance(b: EnergyBalance): BalanceModel {
  const s = b.summary;
  const labelOf = (x: BalanceBucket) => {
    const t = Date.parse(x.ts);
    return b.grain === 'hour' ? `${dayLabelOf(t)} ${p2(siteParts(t).h)}:00` : dayLabelOf(t);
  };
  return {
    labels: b.series.map(labelOf),
    incomer: b.series.map((x) => x.incomerKwh),
    children: b.series.map((x) => x.childrenKwh),
    // an incomplete balance states no loss for the period, so not for its hours or days either (answers 18, 134)
    lossPct: b.series.map((x) =>
      x.residualPct === null || isIncomplete(b.coverage) ? null : +x.residualPct.toFixed(2),
    ),
    incomerName: b.incomer?.name ?? 'Incomer',
    incomerKwh: s.incomerKwh,
    childrenKwh: s.childrenKwh,
    lossKwh: s.residualKwh,
    lossPctTotal: s.residualPct,
    incomerEstimatedKwh: s.incomerEstimatedKwh ?? null,
    childrenEstimatedKwh: s.childrenEstimatedKwh ?? null,
    estimatedPct: s.estimatedPct ?? null,
    coverage: b.coverage ?? null,
  };
}

export interface AreaRow {
  id: string;
  name: string;
  meters: number;
  /** Sum of the meters below the area. */
  sumKwh: number | null;
  /** The area's own energy (its total meter). */
  areaKwh: number | null;
  diffKwh: number | null;
  share: number | null;
  /** The estimated (gap) part of the two kWh figures; a meter's own row has none (the API gives none per child). */
  sumEstimatedKwh?: number;
  areaEstimatedKwh?: number;
  /** Meters behind this area's figures and which have no data (B-2). */
  coverage: MeterCoverage | null;
}

/** One row of "Balance by Area" from the area's own balance (total meter against the meters below it). */
export function areaRow(
  child: { nodeId: string; name: string; deviceIds: string[] },
  bal: EnergyBalance | null,
  incomerKwh: number | null,
  /** A child that is itself a meter has no balance of its own: its energy from the parent's balance. */
  ownKwh: number | null = null,
): AreaRow {
  if (!bal || bal.children.length === 0)
    return {
      id: child.nodeId,
      name: child.name,
      meters: child.deviceIds.length,
      sumKwh: ownKwh,
      areaKwh: ownKwh,
      diffKwh: ownKwh === null ? null : 0,
      share: ownKwh !== null && incomerKwh ? (100 * ownKwh) / incomerKwh : null,
      coverage: null,
    };
  const meters = new Set(bal.children.flatMap((c) => c.deviceIds)).size;
  // An area without a total meter is the sum of what is metered below it: its energy equals that sum.
  const below = bal.series.reduce<number | null>(
    (a, b) => (b.childrenKwh === null ? a : (a ?? 0) + b.childrenKwh),
    null,
  );
  const sum = bal.incomer ? bal.summary.childrenKwh : below;
  const area = bal.incomer ? bal.summary.incomerKwh : below;
  // a meter without data counts as nothing, so the difference would be inflated: a dash then (B-2)
  const diff = isIncomplete(bal.coverage)
    ? null
    : area !== null && sum !== null
      ? Math.abs(area - sum) < 0.005
        ? 0
        : area - sum
      : null;
  const belowEst = bal.series.reduce((a, b) => a + (b.childrenEstimatedKwh ?? 0), 0);
  const sumEst = bal.incomer ? (bal.summary.childrenEstimatedKwh ?? 0) : belowEst;
  const areaEst = bal.incomer ? (bal.summary.incomerEstimatedKwh ?? 0) : belowEst;
  return {
    id: child.nodeId,
    name: child.name,
    meters,
    sumEstimatedKwh: sumEst,
    areaEstimatedKwh: areaEst,
    sumKwh: sum,
    areaKwh: area,
    diffKwh: diff,
    share: area !== null && incomerKwh ? (100 * area) / incomerKwh : null,
    coverage: bal.coverage ?? null,
  };
}

/* ---------- data health ---------- */

export interface HealthRow {
  id: string;
  name: string;
  /** null while the meter is collecting (under 10 minutes of history) or has had no data for 15 minutes: listed, not scored. */
  pct: number | null;
  /** Set when nothing has been received from this meter for over 15 minutes (it may still have a percentage). */
  noData?: { since: string; message: string; overLookback?: boolean };
  note?: string;
}

/**
 * Meters, scored ones worst first and then the meters still collecting data (pct null, listed so the count of
 * active meters is complete). Retired or unknown meters (no name) are never listed.
 */
export function healthRows(
  devices: readonly {
    id: string;
    pct: number | null;
    noData?: { since: string; message: string; overLookback?: boolean };
    note?: string;
  }[],
  names: ReadonlyMap<string, string>,
): HealthRow[] {
  const rows = devices
    .filter((d) => names.has(d.id) && (d.pct === null || Number.isFinite(d.pct)))
    .map((d) => ({
      id: d.id,
      name: names.get(d.id)!,
      pct: d.pct,
      ...(d.noData ? { noData: d.noData } : {}),
      ...(d.note ? { note: d.note } : {}),
    }));
  const scored = rows
    .filter((r) => r.pct !== null)
    .sort((a, b) => (a.pct as number) - (b.pct as number));
  const unscored = rows
    .filter((r) => r.pct === null)
    .sort((a, b) => Number(!!b.noData) - Number(!!a.noData) || a.name.localeCompare(b.name));
  return [...scored, ...unscored];
}

/** The CSV of Data Health by Meter; the notes get a column of their own, only when there is one. */
export function healthCsv(rows: readonly HealthRow[]) {
  const noted = rows.some((r) => r.note);
  return {
    headers: ['Meter', 'Data health %', ...(noted ? ['Note'] : [])],
    rows: rows.map((r) => [
      r.name,
      r.noData
        ? r.pct === null
          ? noDataText(r.noData)
          : `${+r.pct.toFixed(2)} (${noDataText(r.noData)})`
        : r.pct === null
          ? 'Collecting data'
          : +r.pct.toFixed(2),
      ...(noted ? [r.note ?? ''] : []),
    ]),
  };
}

export const healthColour = (pct: number): 'ok' | 'warn' | 'bad' =>
  pct >= LIMITS.dqOk ? 'ok' : pct >= LIMITS.dqWarn ? 'warn' : 'bad';

/* ---------- alarm summary ---------- */

export interface CommEvent {
  id: string;
  at: number;
  deviceId: string | null;
  active: boolean;
  /** Outage length so far (active) or until it cleared. */
  durationMs: number;
}

/** Communication-loss alarms of a period as a timeline, newest first. */
export function commEvents(items: readonly AlarmDto[], now: number): CommEvent[] {
  return items
    .filter((a) => a.kind === 'comm_loss')
    .map((a) => {
      const at = Date.parse(a.startedAt);
      const end = a.clearedAt ? Date.parse(a.clearedAt) : now;
      return {
        id: a.id,
        at,
        deviceId: a.deviceId,
        active: a.state === 'active',
        durationMs: Math.max(0, end - at),
      };
    })
    .sort((a, b) => b.at - a.at);
}

/** One row of the Communication Events timeline: a communication-loss alarm or a system event. */
export interface CommTimelineRow {
  id: string;
  at: number;
  kind: 'comm' | 'system';
  /** Communication loss only: the outage is still open. */
  active: boolean;
  /** Communication loss only: outage length so far (open) or until it cleared. */
  durationMs: number | null;
  deviceId: string | null;
  /** The alarm's own text (communication loss) or the event text (system event). */
  text: string;
}

const COMM_LOSS_TEXT = 'No response from meter (timeout)';

/** Event feed items that are not communication entries: the communication alarms already carry those. */
const isSystemEvent = (e: EventItem) => !/^comm/.test(e.kind) && !isHousekeeping(e);

/** A feed event without its own message: the partial reads by their label, the rest by their kind. */
const systemText = ({ kind, detail }: EventItem) =>
  kind.startsWith('partial_read') ? kindMeta(kind, detail).label : kind.replace(/_/g, ' ');

/**
 * Communication Events (mockup): the period's communication-loss alarms and system events (device-event feed)
 * merged into one list, newest first. An open outage's length is the alarm's `durationS` when the source gives
 * one, else `now - start`.
 */
export function commTimeline(
  alarms: readonly (AlarmDto & { durationS?: number | null })[],
  events: readonly EventItem[],
  now: number,
  range: { from: number; to: number },
): CommTimelineRow[] {
  const inRange = (t: number) => Number.isFinite(t) && t >= range.from && t < range.to;
  const rows: CommTimelineRow[] = [];
  for (const a of alarms) {
    if (a.kind !== 'comm_loss') continue;
    const at = Date.parse(a.startedAt);
    if (!inRange(at)) continue;
    const active = a.state === 'active';
    const end = a.clearedAt ? Date.parse(a.clearedAt) : now;
    const msg = a.detail?.['message'];
    rows.push({
      id: a.id,
      at,
      kind: 'comm',
      active,
      durationMs: Math.max(0, active && a.durationS != null ? a.durationS * 1000 : end - at),
      deviceId: a.deviceId,
      text: typeof msg === 'string' && msg ? msg : COMM_LOSS_TEXT,
    });
  }
  for (const e of events) {
    if (!isSystemEvent(e)) continue;
    const at = Date.parse(e.time);
    if (!inRange(at)) continue;
    const msg = e.detail?.['message'];
    rows.push({
      id: e.id,
      at,
      kind: 'system',
      active: false,
      durationMs: null,
      deviceId: e.deviceId,
      text: typeof msg === 'string' && msg ? msg : systemText(e),
    });
  }
  return rows.sort((a, b) => b.at - a.at);
}

/** Header numbers of the timeline: loss events, system events, longest outage (ms). */
export function commTimelineCounts(rows: readonly CommTimelineRow[]) {
  const loss = rows.filter((r) => r.kind === 'comm');
  return {
    loss: loss.length,
    system: rows.length - loss.length,
    longestMs: loss.reduce((m, r) => Math.max(m, r.durationMs ?? 0), 0),
  };
}

/* ---------- Site Now ---------- */

/** Hour-bucket starts of the site day that starts at `from`. */
export const dayHours = (from: number, hours = 24): number[] =>
  Array.from({ length: hours }, (_, i) => from + i * HOUR);

/**
 * Total of hourly values up to `cutoff`: whole hours before it plus the elapsed share of the hour it falls in.
 * Gaps (null) are skipped. Used for "vs yesterday at the same time".
 */
export function proratedTotal(
  values: readonly (number | null)[],
  from: number,
  cutoff: number,
): number | null {
  let total = 0;
  let any = false;
  values.forEach((v, i) => {
    if (v === null) return;
    const start = from + i * HOUR;
    const share = Math.min(1, Math.max(0, (cutoff - start) / HOUR));
    if (share <= 0) return;
    total += v * share;
    any = true;
  });
  return any ? total : null;
}

/**
 * Highest demand of a day from the hourly bins of the meters it is read from. One meter: its highest point.
 * Several (a node without a total meter): the highest hourly average of their sum, since the maxima of
 * different meters are not simultaneous.
 */
export function peakDemand(
  perDevice: readonly (readonly TPoint[])[],
  from: number,
  /** Hours in the day: 24, or 23 / 25 on the day a production-day start changes. */
  hours = 24,
): { v: number; at: number } | null {
  if (perDevice.length === 0) return null;
  if (perDevice.length === 1) return peakOf(perDevice[0]!);
  const bins = perDevice.map((pts) => hourBins(pts, from, hours).avg);
  let best: { v: number; at: number } | null = null;
  for (let h = 0; h < hours; h++) {
    let sum = 0;
    let ok = true;
    for (const b of bins) {
      if (b[h] === null) ok = false;
      else sum += b[h]!;
    }
    if (ok && (best === null || sum > best.v)) best = { v: sum, at: from + h * HOUR };
  }
  return best;
}

export const mdiGauge = (pct: number): 'ok' | 'warn' | 'crit' =>
  pct >= 100 * LIMITS.mdiCrit ? 'crit' : pct >= 100 * LIMITS.mdiWarn ? 'warn' : 'ok';

/** Alarms per kind, counting only the AD-B3 set (same predicate as the counts the server and header use). */
export function countedByKind(
  items: readonly (Pick<AlarmDto, 'state' | 'acknowledgedAt'> & {
    kind: string;
    priority?: string;
    shelvedUntil?: string | null;
    suppressed?: boolean;
  })[],
  now = Date.now(),
): Map<string, number> {
  const out = new Map<string, number>();
  for (const a of items) if (isCountedAd3(a, now)) out.set(a.kind, (out.get(a.kind) ?? 0) + 1);
  return out;
}
