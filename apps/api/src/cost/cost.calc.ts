import {
  bucketStarts,
  isPeakHour,
  isTariffConfigured,
  siteMidnight,
  siteParts,
  startOfSiteDay,
  startOfSiteHour,
  startOfSiteMonth,
  toSiteIso,
  TARIFF_CURRENCY,
  type CostBucket,
  type CostComponents,
  type CostResponse,
  type TariffDoc,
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
  tariff: TariffDoc;
  from: number;
  to: number;
  grain: 'day' | 'month' | 'total';
  hours: readonly CostHour[];
  /** False when no meter delivered any energy value. */
  hasEnergy: boolean;
  peaks: MonthPeaks;
  warnings?: string[];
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
  const { tariff: t } = i;
  const warnings = [...(i.warnings ?? [])];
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
  if (!isTariffConfigured(t)) {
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

  if (t.mdiRatePerKw === null) warnings.push('MDI rate is not set; MDI charge left out');
  if (t.fixedChargePerMonth === null) warnings.push('Fixed charge is not set; left out');
  if (!i.hasEnergy) warnings.push('No energy data for the selected meters in this period');

  const hourKwh = new Map(i.hours.map((h) => [h.t, h.kwh]));
  const hourMeters = new Map(i.hours.map((h) => [h.t, h.meters ?? i.meterCount ?? 1]));
  const energyIn = (s: number, e: number) => {
    let peak = 0;
    let off = 0;
    let seen = false;
    for (let h = Math.ceil(s / HOUR_MS) * HOUR_MS; h < e; h += HOUR_MS) {
      const k = hourKwh.get(h);
      if (k === undefined) continue;
      seen = true;
      if (isPeakHour(t, siteParts(h).h)) peak += k;
      else off += k;
    }
    return { peak, off, seen };
  };
  /** Site hours of [s, e) and how many of them have an energy reading. */
  const hoursIn = (s: number, e: number) => {
    let expected = 0;
    let reported = 0;
    let any = false;
    // only hours that have fully passed can be missing; the hour in progress and the future are not
    const end = Math.min(e, startOfSiteHour(i.now ?? Date.now()));
    for (let h = Math.ceil(s / HOUR_MS) * HOUR_MS; h < end; h += HOUR_MS) {
      expected++;
      const m = hourMeters.get(h);
      if (m !== undefined) any = true;
      if (m !== undefined && m >= (i.meterCount ?? 1)) reported++;
    }
    return { expected, reported, any };
  };

  let missingPeak = false;
  const window = (s: number, e: number): CostComponents => {
    const { peak, off, seen } = energyIn(s, e);
    // A window in which no meter delivered any hour has no energy cost: null (a dash), never 0.
    const hasData = i.hasEnergy && seen;
    const offpeak = hasData ? off * (t.offPeakRatePerKwh as number) : null;
    const peakCost = !hasData ? null : t.peakRatePerKwh === null ? 0 : peak * t.peakRatePerKwh;
    let mdi: number | null = null;
    let fixed: number | null = null;
    for (const seg of monthSegments(s, e)) {
      if (t.mdiRatePerKw !== null) {
        const kw = i.peaks.get(seg.monthStart) ?? null;
        if (kw === null) missingPeak = true;
        else mdi = (mdi ?? 0) + kw * t.mdiRatePerKw * seg.frac;
      }
      if (t.fixedChargePerMonth !== null) fixed = (fixed ?? 0) + t.fixedChargePerMonth * seg.frac;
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
    const start = i.grain === 'day' ? startOfSiteDay(i.from) : startOfSiteMonth(i.from);
    const starts = bucketStarts(start, i.to, i.grain);
    for (let k = 0; k < starts.length; k++) {
      const b0 = starts[k]!;
      const b1 =
        k + 1 < starts.length
          ? starts[k + 1]!
          : i.grain === 'day'
            ? b0 + 86_400_000
            : siteMidnight(siteParts(b0).y, siteParts(b0).m + 1, 1);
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
    offpeakKwh: i.hasEnergy ? Math.round(all.off * 1000) / 1000 : null,
    peakKwh: i.hasEnergy ? Math.round(all.peak * 1000) / 1000 : null,
    mdiPeakKw: peaks.length ? Math.max(...peaks) : null,
    totals,
    buckets,
    warnings,
  };
}
