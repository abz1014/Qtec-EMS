import { EMPTY_TARIFF, siteMidnight, type TariffDoc, type TariffSlice } from '@qtech-ems/contracts';
import { computeCost, type CostHour } from './cost.calc';

/**
 * Golden numbers for tariff versions (C-3, OD-06). Every example is small enough to check by hand. 1 kWh is used in
 * every hour so the kWh of a band is just its number of hours.
 *
 * Version A: off-peak 10, peak 20 (peak 18:00-22:00), MDI 100 per kW, fixed 3000 per month.
 * Version B: off-peak 12, peak 30 (peak 17:00-21:00), MDI 200 per kW, fixed 6000 per month.
 */
const H = 3_600_000;
const A: TariffDoc = {
  ...EMPTY_TARIFF,
  peakWindows: [{ startHour: 18, endHour: 22 }],
  peakRatePerKwh: 20,
  offPeakRatePerKwh: 10,
  mdiRatePerKw: 100,
  fixedChargePerMonth: 3000,
};
const B: TariffDoc = {
  ...EMPTY_TARIFF,
  peakWindows: [{ startHour: 17, endHour: 21 }],
  peakRatePerKwh: 30,
  offPeakRatePerKwh: 12,
  mdiRatePerKw: 200,
  fixedChargePerMonth: 6000,
};
/** Energy rates only (no MDI, no fixed charge), to keep the energy examples to energy. */
const energyOnly = (t: TariffDoc): TariffDoc => ({
  ...t,
  mdiRatePerKw: null,
  fixedChargePerMonth: null,
});
const day = (d: number) => siteMidnight(2026, 10, d); // November 2026 (30 days), site time
const hoursOf = (from: number, to: number): CostHour[] => {
  const out: CostHour[] = [];
  for (let t = from; t < to; t += H) out.push({ t, kwh: 1 });
  return out;
};
const run = (
  versions: TariffSlice[] | undefined,
  tariff: TariffDoc,
  from: number,
  to: number,
  grain: 'day' | 'month' | 'total' = 'total',
  peaks = new Map<number, number | null>(),
) =>
  computeCost({
    tariff,
    versions,
    from,
    to,
    grain,
    hours: hoursOf(from, to),
    hasEnergy: true,
    peaks,
    now: siteMidnight(2027, 0, 1),
  });

describe('tariff versions: golden numbers', () => {
  it('1. a month split across two versions (B from 16 November 00:00)', () => {
    const peaks = new Map([[day(1), 500]]);
    const r = run(
      [
        { from: -Infinity, tariff: A },
        { from: day(16), tariff: B },
      ],
      A,
      day(1),
      day(31),
      'month',
      peaks,
    );
    // 15 days on A: 4 peak h x 15 = 60 kWh x 20 = 1200; 20 off h x 15 = 300 kWh x 10 = 3000
    // 15 days on B: 60 kWh x 30 = 1800; 300 kWh x 12 = 3600
    expect(r.totals.peak).toBe(1200 + 1800);
    expect(r.totals.offpeak).toBe(3000 + 3600);
    // fixed: half the month on each: 3000 x 0.5 + 6000 x 0.5 = 4500
    expect(r.totals.fixed).toBe(4500);
    // MDI, peak 500 kW: 500 x 100 x 0.5 + 500 x 200 x 0.5 = 25000 + 50000
    expect(r.totals.mdi).toBe(75000);
    expect(r.totals.total).toBe(3000 + 6600 + 4500 + 75000); // 89100
    expect(r.peakKwh).toBe(120);
    expect(r.offpeakKwh).toBe(600);
    // the same month on A alone: 2400 + 6000 + 3000 + 50000 = 61400
    const alone = run(undefined, A, day(1), day(31), 'month', peaks);
    expect(alone.totals.total).toBe(61400);
  });

  it('7. owner answer 147: the month peak sits in the first part and both parts use that same kW', () => {
    // B starts on 11 November: 10 days on A, 20 days on B. The month's one peak (400 kW) falls on 5 November,
    // inside the first part; the second part must charge with the same 400 kW, not a separate maximum.
    const peaks = new Map([[day(1), 400]]);
    const r = run(
      [
        { from: -Infinity, tariff: A },
        { from: day(11), tariff: B },
      ],
      A,
      day(1),
      day(31),
      'month',
      peaks,
    );
    // 400 x 100 x 10/30 + 400 x 200 x 20/30 = 13333.33 + 53333.33
    expect(r.totals.mdi).toBe(66666.67);
    // the same peak on each rate set alone, pro-rated by days, gives the two parts
    const aOnly = run(undefined, A, day(1), day(31), 'month', peaks).totals.mdi!;
    const bOnly = run(undefined, B, day(1), day(31), 'month', peaks).totals.mdi!;
    expect(aOnly).toBe(40000);
    expect(bOnly).toBe(80000);
    expect(r.totals.mdi).toBeCloseTo((aOnly * 10) / 30 + (bOnly * 20) / 30, 2);
  });

  it('2. a version that starts in the middle of a day (B from 10 November 12:00)', () => {
    const r = run(
      [
        { from: -Infinity, tariff: energyOnly(A) },
        { from: day(10) + 12 * H, tariff: energyOnly(B) },
      ],
      A,
      day(10),
      day(11),
    );
    // 00:00-11:59 on A: no peak hour (A peaks 18-22), 12 h x 10 = 120
    // 12:00-23:59 on B: peak 17,18,19,20 = 4 h x 30 = 120; off 8 h x 12 = 96
    expect(r.totals.offpeak).toBe(120 + 96);
    expect(r.totals.peak).toBe(120);
    expect(r.totals.total).toBe(336);
    // A alone would be 4 x 20 + 20 x 10 = 280
    expect(run(undefined, energyOnly(A), day(10), day(11)).totals.total).toBe(280);
  });

  it('3. peak band edges across a change (B from 10 November 18:00)', () => {
    const r = run(
      [
        { from: -Infinity, tariff: energyOnly(A) },
        { from: day(10) + 18 * H, tariff: energyOnly(B) },
      ],
      A,
      day(10),
      day(11),
    );
    // 00:00-17:59 on A: 18 h, all off-peak (17:00 is not peak on A) = 180
    // 18:00-23:59 on B: 18, 19, 20 are peak (3 h x 30 = 90); 21, 22, 23 are off-peak (3 h x 12 = 36)
    expect(r.totals.offpeak).toBe(180 + 36);
    expect(r.totals.peak).toBe(90);
    expect(r.totals.total).toBe(306);
    expect(r.peakKwh).toBe(3);
    expect(r.offpeakKwh).toBe(21);
  });

  it('4. a period entirely before the first change is identical to today', () => {
    const versions: TariffSlice[] = [
      { from: -Infinity, tariff: A },
      { from: day(16), tariff: B },
    ];
    const peaks = new Map([[day(1), 500]]);
    const withVersions = run(versions, A, day(1), day(3), 'day', peaks);
    const today = run(undefined, A, day(1), day(3), 'day', peaks);
    expect(withVersions).toEqual(today);
    // 2 days x (4 x 20 + 20 x 10) = 560 of energy
    expect(withVersions.totals.peak! + withVersions.totals.offpeak!).toBe(560);
  });

  it('5. day buckets either side of a change', () => {
    const r = run(
      [
        { from: -Infinity, tariff: energyOnly(A) },
        { from: day(16), tariff: energyOnly(B) },
      ],
      A,
      day(15),
      day(17),
      'day',
    );
    expect(r.buckets.map((b) => b.total)).toEqual([280, 360]); // 15th: 80 + 200; 16th: 4 x 30 + 20 x 12
    expect(r.totals.total).toBe(640);
  });

  it('6. a version without energy rates leaves its hours out and says so', () => {
    const r = run(
      [
        { from: -Infinity, tariff: energyOnly(A) },
        { from: day(10) + 12 * H, tariff: EMPTY_TARIFF },
      ],
      A,
      day(10),
      day(11),
    );
    expect(r.configured).toBe(true);
    // only 00:00-11:59 on A: 12 off-peak hours x 10
    expect(r.totals.total).toBe(120);
    expect(r.warnings.some((w) => w.includes('no energy rates'))).toBe(true);
  });
});
