import {
  DEFAULT_CALENDAR_RULE,
  EMPTY_TARIFF,
  siteMidnight,
  type TariffDoc,
} from '@qtech-ems/contracts';
import { computeCost, monthSegments, type CostHour } from './cost.calc';

const H = 3_600_000;
const D = 24 * H;
const tariff: TariffDoc = {
  ...EMPTY_TARIFF,
  peakWindows: [{ startHour: 18, endHour: 22 }],
  peakRatePerKwh: 41,
  offPeakRatePerKwh: 32,
  mdiRatePerKw: 1250,
  fixedChargePerMonth: 150000,
};
const hoursOf = (from: number, to: number, kwh: number): CostHour[] => {
  const out: CostHour[] = [];
  for (let t = from; t < to; t += H) out.push({ t, kwh });
  return out;
};

describe('computeCost', () => {
  it('not configured: no amounts', () => {
    const r = computeCost({
      tariff: EMPTY_TARIFF,
      from: 0,
      to: D,
      grain: 'total',
      hours: [],
      hasEnergy: false,
      peaks: new Map(),
    });
    expect(r.configured).toBe(false);
    expect(r.totals).toEqual({ offpeak: null, peak: null, mdi: null, fixed: null, total: null });
    expect(r.offpeakKwh).toBeNull();
    expect(r.buckets).toEqual([]);
  });

  it('peak windows set but no peak rate: not configured, no amounts', () => {
    const t: TariffDoc = { ...tariff, peakRatePerKwh: null };
    const day = siteMidnight(2026, 10, 10);
    const r = computeCost({
      tariff: t,
      from: day,
      to: day + D,
      grain: 'day',
      hours: hoursOf(day, day + D, 1),
      hasEnergy: true,
      peaks: new Map(),
    });
    expect(r.configured).toBe(false);
    expect(r.totals.total).toBeNull();
    expect(r.buckets).toEqual([]);
  });

  it('peak window edges: 18:00 is peak, 22:00 is off-peak (site time)', () => {
    const day = siteMidnight(2026, 10, 10);
    const hours = hoursOf(day, day + D, 1);
    const r = computeCost({
      tariff,
      from: day,
      to: day + D,
      grain: 'total',
      hours,
      hasEnergy: true,
      peaks: new Map([[siteMidnight(2026, 10, 1), 100]]),
    });
    expect(r.peakKwh).toBe(4);
    expect(r.offpeakKwh).toBe(20);
    expect(r.totals.peak).toBe(4 * 41);
    expect(r.totals.offpeak).toBe(20 * 32);
  });

  it('month boundary in PKT: 30 Nov 23:00 to 1 Dec 01:00 splits across both months', () => {
    const from = siteMidnight(2026, 10, 30) + 23 * H;
    const to = siteMidnight(2026, 11, 1) + 1 * H;
    const nov = siteMidnight(2026, 10, 1);
    const dec = siteMidnight(2026, 11, 1);
    const segs = monthSegments(from, to);
    expect(segs.map((s) => s.monthStart)).toEqual([nov, dec]);
    const r = computeCost({
      tariff,
      from,
      to,
      grain: 'month',
      hours: hoursOf(from, to, 10),
      hasEnergy: true,
      peaks: new Map([
        [nov, 800],
        [dec, 600],
      ]),
    });
    expect(r.buckets).toHaveLength(2);
    expect(r.buckets[0]!.ts).toBe('2026-11-01T00:00:00+05:00');
    expect(r.buckets[1]!.ts).toBe('2026-12-01T00:00:00+05:00');
    expect(r.buckets[0]!.offpeak).toBe(320);
    expect(r.buckets[1]!.offpeak).toBe(320);
    const novFrac = H / (30 * D);
    const decFrac = H / (31 * D);
    expect(r.buckets[0]!.mdi).toBeCloseTo(800 * 1250 * novFrac, 1);
    expect(r.buckets[1]!.mdi).toBeCloseTo(600 * 1250 * decFrac, 1);
    expect(r.buckets[0]!.fixed).toBeCloseTo(150000 * novFrac, 1);
    expect(r.totals.total).toBeCloseTo(r.buckets[0]!.total! + r.buckets[1]!.total!, 1);
    expect(r.mdiPeakKw).toBe(800);
  });

  it('full month carries the whole MDI and fixed charge (F1 allocation)', () => {
    const from = siteMidnight(2026, 10, 1);
    const to = siteMidnight(2026, 11, 1);
    const r = computeCost({
      tariff,
      from,
      to,
      grain: 'month',
      hours: hoursOf(from, to, 1),
      hasEnergy: true,
      peaks: new Map([[from, 900]]),
    });
    expect(r.totals.mdi).toBe(900 * 1250);
    expect(r.totals.fixed).toBe(150000);
    expect(r.buckets).toHaveLength(1);
    expect(r.buckets[0]!.mdi).toBe(900 * 1250);
  });

  it('day grain splits the month charge by day share and sums to the total', () => {
    const from = siteMidnight(2026, 10, 1);
    const to = siteMidnight(2026, 10, 4);
    const r = computeCost({
      tariff,
      from,
      to,
      grain: 'day',
      hours: hoursOf(from, to, 1),
      hasEnergy: true,
      peaks: new Map([[from, 900]]),
    });
    expect(r.buckets).toHaveLength(3);
    expect(r.buckets[0]!.fixed).toBe(5000);
    expect(r.buckets.reduce((a, b) => a + b.total!, 0)).toBeCloseTo(r.totals.total!, 1);
  });

  it('missing rates give null components and warnings, not zero', () => {
    const t: TariffDoc = { ...tariff, mdiRatePerKw: null, fixedChargePerMonth: null };
    const day = siteMidnight(2026, 10, 10);
    const r = computeCost({
      tariff: t,
      from: day,
      to: day + D,
      grain: 'total',
      hours: hoursOf(day, day + D, 1),
      hasEnergy: true,
      peaks: new Map(),
    });
    expect(r.configured).toBe(true);
    expect(r.totals.mdi).toBeNull();
    expect(r.totals.fixed).toBeNull();
    expect(r.totals.total).toBe(4 * 41 + 20 * 32);
    expect(r.warnings.join(' ')).toMatch(/MDI rate is not set/);
    expect(r.warnings.join(' ')).toMatch(/Fixed charge is not set/);
  });

  it('no energy data: energy components null, warning', () => {
    const day = siteMidnight(2026, 10, 10);
    const r = computeCost({
      tariff,
      from: day,
      to: day + D,
      grain: 'total',
      hours: [],
      hasEnergy: false,
      peaks: new Map(),
    });
    expect(r.offpeakKwh).toBeNull();
    expect(r.totals.offpeak).toBeNull();
    expect(r.warnings.join(' ')).toMatch(/No energy data/);
  });

  it('a day with 20 of 24 hours reported is partial; a full day and an empty day are not (C4)', () => {
    const d1 = siteMidnight(2026, 10, 10);
    const d2 = d1 + D;
    const d3 = d2 + D;
    const r = computeCost({
      tariff,
      from: d1,
      to: d3 + D,
      grain: 'day',
      // day 1 complete, day 2 has 20 of 24 hours, day 3 has none
      hours: [...hoursOf(d1, d2, 1), ...hoursOf(d2, d2 + 20 * H, 1)],
      hasEnergy: true,
      peaks: new Map(),
    });
    expect(r.buckets.map((b) => b.partial)).toEqual([false, true, false]);
    expect(r.buckets[2]!.offpeak).toBeNull();
  });

  it('a day in progress is partial only when a past hour is missing (future hours are not missing)', () => {
    const d1 = siteMidnight(2026, 10, 10);
    const now = d1 + 10 * H + 30 * 60_000; // 10:30: hours 0..9 are over, hour 10 is in progress
    const run = (hours: CostHour[]) =>
      computeCost({
        tariff,
        from: d1,
        to: d1 + D,
        grain: 'day',
        hours,
        hasEnergy: true,
        peaks: new Map(),
        now,
      }).buckets[0]!.partial;
    expect(run(hoursOf(d1, d1 + 10 * H, 1))).toBe(false);
    expect(run([...hoursOf(d1, d1 + 4 * H, 1), ...hoursOf(d1 + 5 * H, d1 + 10 * H, 1)])).toBe(true);
  });

  it('a gap in one meter of several makes the hour, and the day, partial (C4)', () => {
    const d1 = siteMidnight(2026, 10, 10);
    const now = d1 + 2 * D;
    const hours: CostHour[] = [
      ...hoursOf(d1, d1 + 20 * H, 2).map((h) => ({ ...h, meters: 2 })),
      ...hoursOf(d1 + 20 * H, d1 + D, 1).map((h) => ({ ...h, meters: 1 })),
    ];
    const run = (hs: CostHour[]) =>
      computeCost({
        tariff,
        from: d1,
        to: d1 + D,
        grain: 'day',
        hours: hs,
        hasEnergy: true,
        peaks: new Map(),
        meterCount: 2,
        now,
      }).buckets[0]!.partial;
    expect(run(hours)).toBe(true);
    expect(run(hoursOf(d1, d1 + D, 2).map((h) => ({ ...h, meters: 2 })))).toBe(false);
  });

  it('a clipped last day is judged against the hours inside the period', () => {
    const d1 = siteMidnight(2026, 10, 10);
    const r = computeCost({
      tariff,
      from: d1,
      to: d1 + 12 * H,
      grain: 'day',
      hours: hoursOf(d1, d1 + 12 * H, 1),
      hasEnergy: true,
      peaks: new Map(),
    });
    expect(r.buckets[0]!.partial).toBe(false);
  });

  it('a day inside a data gap has null energy cost, never 0 (X3Q-P1-05)', () => {
    const d0 = siteMidnight(2026, 10, 10);
    // day 0 and day 2 have data, day 1 has none although other days do
    const hours = [...hoursOf(d0, d0 + D, 1), ...hoursOf(d0 + 2 * D, d0 + 3 * D, 1)];
    const r = computeCost({
      tariff: { ...tariff, mdiRatePerKw: null, fixedChargePerMonth: null },
      from: d0,
      to: d0 + 3 * D,
      grain: 'day',
      hours,
      hasEnergy: true,
      peaks: new Map(),
    });
    expect(r.buckets).toHaveLength(3);
    expect(r.buckets[1]).toMatchObject({ offpeak: null, peak: null, total: null });
    expect(r.buckets[0]!.total).toBeGreaterThan(0);
    expect(r.buckets[2]!.total).toBeGreaterThan(0);
    // the period total still adds the days that have data
    expect(r.totals.total).toBeCloseTo(r.buckets[0]!.total! + r.buckets[2]!.total!, 2);
  });

  it('missing demand reading warns and leaves MDI null', () => {
    const day = siteMidnight(2026, 10, 10);
    const r = computeCost({
      tariff,
      from: day,
      to: day + D,
      grain: 'total',
      hours: hoursOf(day, day + D, 1),
      hasEnergy: true,
      peaks: new Map([[siteMidnight(2026, 10, 1), null]]),
    });
    expect(r.totals.mdi).toBeNull();
    expect(r.mdiPeakKw).toBeNull();
    expect(r.warnings.join(' ')).toMatch(/No demand reading/);
  });

  it('no peak windows: everything is off-peak and peak is 0', () => {
    const t: TariffDoc = { ...tariff, peakWindows: [], peakRatePerKwh: null };
    const day = siteMidnight(2026, 10, 10);
    const r = computeCost({
      tariff: t,
      from: day,
      to: day + D,
      grain: 'total',
      hours: hoursOf(day, day + D, 1),
      hasEnergy: true,
      peaks: new Map(),
    });
    expect(r.peakKwh).toBe(0);
    expect(r.totals.peak).toBe(0);
    expect(r.offpeakKwh).toBe(24);
  });
});

describe('computeCost on the production day (C5)', () => {
  const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
  /** 06:00 site time on a day of December 2026. */
  const at6 = (d: number) => siteMidnight(2026, 11, d) + 6 * H;
  /** A different figure every hour, so a misplaced hour changes a sum. */
  const uneven = (from: number, to: number) =>
    hoursOf(from, to, 0).map((h, i) => ({ t: h.t, kwh: 10 + (i % 24) }));
  const run = (from: number, to: number, extra: Partial<Parameters<typeof computeCost>[0]> = {}) =>
    computeCost({
      tariff,
      from,
      to,
      grain: 'day',
      cut,
      hours: uneven(at6(1), at6(20)),
      hasEnergy: true,
      peaks: new Map([[siteMidnight(2026, 11, 1), 500]]),
      now: at6(25),
      ...extra,
    });

  it('seven production days add up to the production week', () => {
    const week = run(at6(7), at6(14));
    expect(week.buckets).toHaveLength(7);
    expect(week.buckets[0]!.ts).toBe('2026-12-07T06:00:00+05:00');
    for (const k of ['offpeak', 'peak', 'mdi', 'fixed', 'total'] as const) {
      const days = week.buckets.reduce((a, b) => a + b[k]!, 0);
      expect(days).toBeCloseTo(week.totals[k]!, 1);
    }
    const oneByOne = Array.from({ length: 7 }, (_, i) => run(at6(7 + i), at6(8 + i)));
    for (const k of ['offpeak', 'peak'] as const) {
      expect(oneByOne.reduce((a, r) => a + r.totals[k]!, 0)).toBeCloseTo(week.totals[k]!, 6);
      oneByOne.forEach((r, i) => expect(r.totals[k]).toBe(week.buckets[i]![k]));
    }
    expect(oneByOne.every((r) => r.buckets.length === 1 && !r.buckets[0]!.partial)).toBe(true);
  });

  it('prices the hours either side of a peak edge and of midnight at their own rate', () => {
    const d = siteMidnight(2026, 11, 7);
    const hours = [5, 6, 17, 18, 21, 22, 29, 30].map((h) => ({ t: d + h * H, kwh: 100 }));
    const r = run(at6(7), at6(8), { hours });
    // 05:00 (the day before) and 06:00 next day are outside; 18:00 and 21:00 are peak
    expect(r.peakKwh).toBe(200);
    expect(r.offpeakKwh).toBe(400);
    expect(r.totals.peak).toBe(200 * 41);
    expect(r.totals.offpeak).toBe(400 * 32);
  });

  it('prices each hour of a production day with the tariff version in force at that hour', () => {
    const change = siteMidnight(2026, 11, 8);
    const dearer = { ...tariff, offPeakRatePerKwh: 50 };
    const hours = [
      { t: change - H, kwh: 100 },
      { t: change, kwh: 100 },
    ];
    const r = run(at6(7), at6(8), {
      hours,
      versions: [
        { from: -Infinity, tariff },
        { from: change, tariff: dearer },
      ],
    });
    expect(r.totals.offpeak).toBe(100 * 32 + 100 * 50);
    expect(r.buckets[0]!.offpeak).toBe(100 * 32 + 100 * 50);
  });

  it('leaves the billing month as it was: calendar month, midnight buckets, whole charges', () => {
    const from = siteMidnight(2026, 11, 1);
    const to = siteMidnight(2027, 0, 1);
    const hours = uneven(from, to);
    const bill = run(from, to, { hours, cut: undefined, now: to });
    const kwhAt = (peak: boolean) =>
      hours
        .filter((h) => {
          const hour = new Date(h.t + 5 * H).getUTCHours();
          return (hour >= 18 && hour < 22) === peak;
        })
        .reduce((a, h) => a + h.kwh, 0);
    expect(bill.totals).toEqual({
      offpeak: kwhAt(false) * 32,
      peak: kwhAt(true) * 41,
      mdi: 500 * 1250,
      fixed: 150000,
      total: kwhAt(false) * 32 + kwhAt(true) * 41 + 500 * 1250 + 150000,
    });
    expect(bill.buckets[0]!.ts).toBe('2026-12-01T00:00:00+05:00');
    expect(bill.buckets).toHaveLength(31);
  });

  it('a dated day-start change makes a 23 hour and a 25 hour day', () => {
    const rule = (effectiveFrom: string, dayStart: string) => ({
      effectiveFrom,
      dayStart,
      shifts: [{ name: 'A', start: dayStart, lengthMinutes: 1440 }],
    });
    for (const [dayStart, length] of [
      ['07:00', 25],
      ['05:00', 23],
    ] as const) {
      const changed = {
        rules: [DEFAULT_CALENDAR_RULE, rule('2026-12-08', dayStart)],
        timeZone: 'Asia/Karachi',
      };
      const end = siteMidnight(2026, 11, 8) + Number(dayStart.slice(0, 2)) * H;
      const hours = hoursOf(at6(1), at6(20), 1);
      const r = run(at6(7), end, { cut: changed, hours });
      expect(r.buckets).toHaveLength(1);
      expect(r.buckets[0]!.partial).toBe(false);
      expect(r.offpeakKwh! + r.peakKwh!).toBe(length);
    }
  });
});

describe('computeCost while the selection has no incomer (until)', () => {
  const from = siteMidnight(2026, 11, 10);
  const to = from + 4 * H;
  const run = (until?: number, grain: 'day' | 'total' = 'total') =>
    computeCost({
      tariff,
      from,
      to,
      grain,
      hours: hoursOf(from, to, 120),
      hasEnergy: true,
      peaks: new Map([[siteMidnight(2026, 11, 1), 500]]),
      now: to + D,
      ...(until === undefined ? {} : { until }),
    });

  it('gives the time before it, as a period that ends there', () => {
    const half = run(from + 2 * H);
    const short = computeCost({
      tariff,
      from,
      to: from + 2 * H,
      grain: 'total',
      hours: hoursOf(from, from + 2 * H, 120),
      hasEnergy: true,
      peaks: new Map([[siteMidnight(2026, 11, 1), 500]]),
      now: to + D,
    });
    expect(half.totals).toEqual(short.totals);
    expect((half.offpeakKwh ?? 0) + (half.peakKwh ?? 0)).toBe(240);
    expect(half.to).toBe(run().to);
  });

  it('charges nothing in a period after the date, the fixed charge included', () => {
    const r = computeCost({
      tariff,
      from,
      to: from + 2 * D,
      grain: 'day',
      hours: hoursOf(from, from + D, 120),
      hasEnergy: true,
      peaks: new Map([[siteMidnight(2026, 11, 1), 500]]),
      now: from + 3 * D,
      until: from + D,
    });
    expect(r.buckets[0]!.total).not.toBeNull();
    expect(r.buckets[1]).toMatchObject({ offpeak: null, peak: null, fixed: null, total: null });
  });

  it('is a dash when the whole period has none, not the fixed charge alone', () => {
    const r = run(from, 'day');
    expect(r.totals).toEqual({ offpeak: null, peak: null, mdi: null, fixed: null, total: null });
    expect(r.buckets[0]!.total).toBeNull();
    expect([r.offpeakKwh, r.peakKwh]).toEqual([null, null]);
    expect(r.warnings.join(' ')).not.toMatch(/No energy data|No demand reading/);
  });
});
