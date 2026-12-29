import {
  bucketStarts,
  isPeakHour,
  isTariffConfigured,
  productionDaysBetween,
  siteMidnight,
  siteParts,
  tariffAt,
  startOfSiteDay,
  startOfSiteHour,
  startOfSiteMonth,
  toSiteIso,
  TARIFF_CURRENCY,
  type CostBucket,
  type CostComponents,
  type CostResponse,
  type PeriodCut,
  type TariffDoc,
  type TariffSlice,
} from '@qtech-ems/contracts';

export const HOUR_MS = 3_600_000;

/** Energy of one site hour (all selected meters added), kWh. */
export interface CostHour {
  /** Hour start, epoch ms. */
  t: number;
  kwh: number;
  /** How many of the selected meters reported this hour (all of them when omitted). */
  meters?: number;
}

/** Peak demand (kW) of the selection per month segment, keyed by the month start (epoch ms). */
export type MonthPeaks = Map<number, number | null>;

export interface CostCalcInput {
  /** The tariff in force for the whole period. Ignored when `versions` is given. */
  tariff: TariffDoc;
  /**
   * Tariff versions sorted by start (C-3, OD-06): each hour is priced with the version in force at that hour.
   * Omitted = one version for all time (`tariff`), which is the same arithmetic as before versions existed.
   */
  versions?: readonly TariffSlice[];
  from: number;
  to: number;
  grain: 'day' | 'month' | 'total';
  /**
   * Set when the period starts on a production day start (owner answer C5): day buckets are then production days.
   * The hours, their rates and the month shares of MDI and the fixed charge are the same either way.
   */
  cut?: PeriodCut;
  hours: readonly CostHour[];
  /** False when no meter delivered any energy value. */
  hasEnergy: boolean;
  peaks: MonthPeaks;
  warnings?: string[];
  /**
   * From this instant the selection has no incomer (owner decision 2026-12-26): no energy, demand, fixed charge or
   * total from then on (a dash), and the time before it keeps its figures.
   */
  until?: number;
  /** Number of selected meters; an hour counts as reported only when every one of them has it. */
  meterCount?: number;
  /** Clock, epoch ms. Hours that have not ended yet are never missing. Default: now. */
  now?: number;
}

export interface MonthSegment {
  /** Segment inside [from, to) and one calendar month (site time). */
  s: number;
  e: number;
  monthStart: number;
  /** Segment length / month length. */
  frac: number;
}

/** Split [s, e) at site calendar month boundaries. */
export function monthSegments(s: number, e: number): MonthSegment[] {
  const out: MonthSegment[] = [];
  let t = s;
  while (t < e) {
    const p = siteParts(t);
    const monthStart = startOfSiteMonth(t);
    const monthEnd = siteMidnight(p.y, p.m + 1, 1);
    const end = Math.min(monthEnd, e);
    out.push({ s: t, e: end, monthStart, frac: (end - t) / (monthEnd - monthStart) });
    t = end;
  }
  return out;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const sumOrNull = (parts: (number | null)[]): number | null => {
  const present = parts.filter((p): p is number => p !== null);
  return present.length ? round2(present.reduce((a, b) => a + b, 0)) : null;
};

/**
 * Pure PKR cost. Energy is split into peak and off-peak by the site-local hour. The MDI charge is the MDI
 * rate times the peak demand of the month segment, and, like the fixed charge, is allocated to a bucket by
 * the share of the calendar month the bucket covers (a full month carries the whole charge). Rates that
 * are not set give a null component and a warning, never 0.
 */
export function computeCost(i: CostCalcInput): CostResponse {
  const slices: readonly TariffSlice[] =
    i.versions && i.versions.length > 0 ? i.versions : [{ from: -Infinity, tariff: i.tariff }];
  /** Versions that price some part of [from, to). */
  const used = slices.filter(
    (v, k) => v.from < i.to && (k + 1 >= slices.length || slices[k + 1]!.from > i.from),
  );
  const configuredUsed = used.filter((v) => isTariffConfigured(v.tariff));
  const warnings = [...(i.warnings ?? [])];
  const until = i.until ?? Infinity;
  /** Nothing of the period is given: it has no incomer from its start on. */
  const none = until <= i.from;
  const base = {
    currency: TARIFF_CURRENCY,
    from: toSiteIso(i.from),
    to: toSiteIso(i.to),
  };
  const nullParts: CostComponents = {
    offpeak: null,
    peak: null,
    mdi: null,
    fixed: null,
    total: null,
  };
  if (configuredUsed.length === 0) {
    return {
      configured: false,
      ...base,
      offpeakKwh: null,
      peakKwh: null,
      mdiPeakKw: null,
      totals: nullParts,
      buckets: [],
      warnings: [],
    };
  }

  if (used.some((v) => v.tariff.mdiRatePerKw === null))
    warnings.push('MDI rate is not set; MDI charge left out');
  if (used.some((v) => v.tariff.fixedChargePerMonth === null))
    warnings.push('Fixed charge is not set; left out');
  if (used.length > configuredUsed.length)
    warnings.push('A tariff version in this period has no energy rates; its hours are left out');
  if (!i.hasEnergy && !none) warnings.push('No energy data for the selected meters in this period');

  const hourKwh = new Map(i.hours.map((h) => [h.t, h.kwh]));
  const hourMeters = new Map(i.hours.map((h) => [h.t, h.meters ?? i.meterCount ?? 1]));
  const energyIn = (s: number, to: number) => {
    const e = Math.min(to, until);
    let peak = 0;
    let off = 0;
    // kWh per version first, then times that version's rate (one version: the same product as before versions)
    const perVersion = new Map<TariffSlice, { peak: number; off: number }>();
    let seen = false;
    for (let h = Math.ceil(s / HOUR_MS) * HOUR_MS; h < e; h += HOUR_MS) {
      const k = hourKwh.get(h);
      if (k === undefined) continue;
      const slice = tariffAt(slices, h);
      const t = slice.tariff;
      const acc = perVersion.get(slice) ?? { peak: 0, off: 0 };
      perVersion.set(slice, acc);
      // an hour under a version without energy rates is left out (warned above)
      if (!isTariffConfigured(t)) continue;
      seen = true;
      if (isPeakHour(t, siteParts(h).h)) {
        peak += k;
        acc.peak += k;
      } else {
        off += k;
        acc.off += k;
      }
    }
    let offCost = 0;
    let peakCost = 0;
    for (const [v, a] of perVersion) {
      offCost += a.off * (v.tariff.offPeakRatePerKwh ?? 0);
      peakCost += a.peak * (v.tariff.peakRatePerKwh ?? 0);
    }
    return { peak, off, seen, offCost, peakCost };
  };
  /** Site hours of [s, e) and how many of them have an energy reading. */
  const hoursIn = (s: number, e: number) => {
    let expected = 0;
    let reported = 0;
    let any = false;
    // only hours that have fully passed can be missing; the hour in progress and the future are not
    const end = Math.min(e, until, startOfSiteHour(i.now ?? Date.now()));
    for (let h = Math.ceil(s / HOUR_MS) * HOUR_MS; h < end; h += HOUR_MS) {
      expected++;
      const m = hourMeters.get(h);
      if (m !== undefined) any = true;
      if (m !== undefined && m >= (i.meterCount ?? 1)) reported++;
    }
    return { expected, reported, any };
  };

  /** The month segment cut at every version start inside it; `frac` stays relative to the whole month. */
  const splitAtVersions = (m: MonthSegment): MonthSegment[] => {
    const monthLen = (m.e - m.s) / m.frac;
    const cuts = slices.map((v) => v.from).filter((f) => f > m.s && f < m.e);
    if (cuts.length === 0) return [m];
    const edges = [m.s, ...cuts, m.e];
    return edges.slice(0, -1).map((a, k) => ({
      s: a,
      e: edges[k + 1]!,
      monthStart: m.monthStart,
      frac: (edges[k + 1]! - a) / monthLen,
    }));
  };
  let missingPeak = false;
  const window = (s: number, to: number): CostComponents => {
    if (s >= until) return { ...nullParts };
    const e = Math.min(to, until);
    const { seen, offCost, peakCost: peakAmount } = energyIn(s, e);
    // A window in which no meter delivered any hour has no energy cost: null (a dash), never 0.
    const hasData = i.hasEnergy && seen;
    const offpeak = hasData ? offCost : null;
    const peakCost = !hasData ? null : peakAmount;
    let mdi: number | null = null;
    let fixed: number | null = null;
    for (const month of monthSegments(s, e)) {
      // a month that straddles a version start is split there; each part uses the rates of its version and
      // carries its share of the month (one version = one part = the same arithmetic as before versions)
      for (const seg of splitAtVersions(month)) {
        const t = tariffAt(slices, seg.s).tariff;
        if (t.mdiRatePerKw !== null) {
          const kw = i.peaks.get(seg.monthStart) ?? null;
          if (kw === null) missingPeak = true;
          else mdi = (mdi ?? 0) + kw * t.mdiRatePerKw * seg.frac;
        }
        if (t.fixedChargePerMonth !== null) fixed = (fixed ?? 0) + t.fixedChargePerMonth * seg.frac;
      }
    }
    const r = {
      offpeak: offpeak === null ? null : round2(offpeak),
      peak: peakCost === null ? null : round2(peakCost),
      mdi: mdi === null ? null : round2(mdi),
      fixed: fixed === null ? null : round2(fixed),
    };
    return { ...r, total: sumOrNull([r.offpeak, r.peak, r.mdi, r.fixed]) };
  };

  const totals = window(i.from, i.to);
  const all = energyIn(i.from, i.to);
  const buckets: CostBucket[] = [];
  if (i.grain !== 'total') {
    const axis: { b0: number; b1: number }[] = [];
    if (i.grain === 'day' && i.cut) {
      for (const d of productionDaysBetween(i.cut.rules, i.cut.timeZone, i.from, i.to))
        axis.push({ b0: d.start, b1: d.end });
    } else {
      const start = i.grain === 'day' ? startOfSiteDay(i.from) : startOfSiteMonth(i.from);
      const starts = bucketStarts(start, i.to, i.grain);
      starts.forEach((b0, k) =>
        axis.push({
          b0,
          b1:
            starts[k + 1] ??
            (i.grain === 'day'
              ? b0 + 86_400_000
              : siteMidnight(siteParts(b0).y, siteParts(b0).m + 1, 1)),
        }),
      );
    }
    for (const { b0, b1 } of axis) {
      const s = Math.max(b0, i.from);
      const e = Math.min(b1, i.to);
      const { expected, reported, any } = hoursIn(s, e);
      // Some hours reported but not all: the energy cost is under-counted. No hour at all is a null, not partial.
      const partial = i.hasEnergy && any && reported < expected;
      buckets.push({ ts: toSiteIso(b0), ...window(s, e), partial });
    }
  }
  if (missingPeak) warnings.push('No demand reading for part of the period; MDI charge incomplete');

  const peaks = [...i.peaks.values()].filter((p): p is number => p !== null);
  return {
    configured: true,
    ...base,
    offpeakKwh: i.hasEnergy && !none ? Math.round(all.off * 1000) / 1000 : null,
    peakKwh: i.hasEnergy && !none ? Math.round(all.peak * 1000) / 1000 : null,
    mdiPeakKw: peaks.length ? Math.max(...peaks) : null,
    totals,
    buckets,
    warnings,
  };
}
