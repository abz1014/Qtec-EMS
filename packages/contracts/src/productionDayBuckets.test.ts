import { describe, expect, it } from "vitest";
import type { EnergyBucket } from "./energy";
import { SITE_OFFSET_MS } from "./periods";
import {
  productionMonthBucketStarts,
  rebucketManyToProductionDays,
  rebucketManyToProductionPeriods,
  rebucketToProductionDays,
} from "./productionDayBuckets";
import { DEFAULT_CALENDAR_RULE } from "./productionCalendar";

const pkt = (d: number, h: number) => Date.UTC(2026, 11, d, h) - SITE_OFFSET_MS;
const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: "Asia/Karachi" };
const hour = (t: number, kwh: number | null, over: Partial<EnergyBucket> = {}): EnergyBucket => ({
  ts: new Date(t).toISOString(),
  energy: kwh === null ? null : String(kwh),
  ...(kwh === null ? {} : { energyKwh: kwh }),
  nOk: 60,
  nGap: 0,
  nReset: 0,
  minutes: 60,
  expectedMinutes: 60,
  complete: true,
  ...over,
});
const range = (fromDay: number, fromH: number, n: number, v: number) =>
  Array.from({ length: n }, (_, i) => hour(pkt(fromDay, fromH) + i * 3_600_000, v));

describe("rebucketToProductionDays", () => {
  it("adds hours 06:00 to 06:00 into one bucket per production day", () => {
    const out = rebucketToProductionDays(range(1, 0, 48, 1), cut);
    // 1 Dec 00:00 to 3 Dec 00:00: 6 hours of the day that began 30 Nov, 24 of 1 Dec, 18 of 2 Dec
    expect(out.map((b) => [b.ts, b.energyKwh])).toEqual([
      [new Date(pkt(1, 6) - 24 * 3_600_000).toISOString(), 6],
      [new Date(pkt(1, 6)).toISOString(), 24],
      [new Date(pkt(2, 6)).toISOString(), 18],
    ]);
    expect(out[1]!.complete).toBe(true);
    expect(out[0]!.complete).toBe(false);
    expect(out[0]!.minutes).toBe(360);
  });

  it("the buckets add up to the hours", () => {
    const hours = range(1, 6, 72, 2.5);
    const out = rebucketToProductionDays(hours, cut);
    expect(out.reduce((a, b) => a + (b.energyKwh ?? 0), 0)).toBe(180);
  });

  it("a day whose hours all lack a value stays null, never 0", () => {
    const hours = [...range(1, 6, 24, 1), ...Array.from({ length: 24 }, (_, i) => hour(pkt(2, 6) + i * 3_600_000, null, { complete: false, nOk: 0, minutes: 0 }))];
    const out = rebucketToProductionDays(hours, cut);
    expect(out[0]!.energy).toBe("24");
    expect(out[1]!.energy).toBeNull();
    expect(out[1]!.energyKwh).toBeUndefined();
    expect(out[1]!.complete).toBe(false);
  });

  it("a missing hour makes the day incomplete; a gap hour keeps its counts", () => {
    const hours = range(1, 6, 24, 1).filter((_, i) => i !== 5);
    expect(rebucketToProductionDays(hours, cut)[0]!.complete).toBe(false);
    const g = range(1, 6, 24, 1);
    g[3] = hour(pkt(1, 9), 1, { nGap: 20, nOk: 40, complete: false });
    const out = rebucketToProductionDays(g, cut)[0]!;
    expect(out.nGap).toBe(20);
    expect(out.complete).toBe(false);
  });

  it("a 25 hour day collects 25 hours", () => {
    const c = {
      timeZone: "Asia/Karachi",
      rules: [
        DEFAULT_CALENDAR_RULE,
        { effectiveFrom: "2026-12-10", dayStart: "07:00", shifts: [{ name: "A", start: "07:00", lengthMinutes: 1440 }] },
      ],
    };
    const out = rebucketToProductionDays(range(9, 6, 25, 1), c);
    expect(out).toHaveLength(1);
    expect(out[0]!.energyKwh).toBe(25);
    expect(out[0]!.complete).toBe(true);
  });
});

describe("rebucketToProductionDays guards", () => {
  it("a day with a missing hour is not complete, even when every hour present is", () => {
    const hours = range(2, 6, 24, 1).filter((_, i) => i !== 10);
    const out = rebucketToProductionDays(hours, cut);
    expect(out).toHaveLength(1);
    expect(out[0]!.complete).toBe(false);
    expect(out[0]!.energyKwh).toBe(23);
  });

  it("a full day of complete hours is complete", () => {
    expect(rebucketToProductionDays(range(2, 6, 24, 1), cut)[0]!.complete).toBe(true);
  });

  it("one incomplete hour makes the day incomplete", () => {
    const hours = range(2, 6, 24, 1);
    hours[3] = hour(pkt(2, 9), 1, { complete: false });
    expect(rebucketToProductionDays(hours, cut)[0]!.complete).toBe(false);
  });

  it("energyKwh is left out when an hour that has energy lacks it, never a partial sum", () => {
    const hours = range(2, 6, 24, 1);
    const { energyKwh: _omit, ...bare } = hours[5]!;
    hours[5] = bare as EnergyBucket;
    const out = rebucketToProductionDays(hours, cut)[0]!;
    expect(out.energyKwh).toBeUndefined();
    expect(out.energy).toBe("24");
  });

  it("a day of hours without any energy has no energy", () => {
    const out = rebucketToProductionDays(range(2, 6, 24, 1).map((h) => ({ ...h, energy: null, energyKwh: undefined })), cut)[0]!;
    expect(out.energy).toBeNull();
  });
});

describe("rebucketManyToProductionDays speed", () => {
  it("100 meters x 744 hours (a month) are placed in well under a second", () => {
    const hours = range(1, 6, 744, 1);
    const many = Array.from({ length: 100 }, () => hours);
    const t0 = performance.now();
    const out = rebucketManyToProductionDays(many, cut);
    const ms = performance.now() - t0;
    expect(out).toHaveLength(100);
    expect(out[0]).toHaveLength(31);
    expect(out[99]!.every((b) => b.energyKwh === 24)).toBe(true);
    // measured about 30 ms; the per-row version took 3.5 to 6 seconds
    expect(ms).toBeLessThan(300);
  });

  it("gives the same buckets as one series at a time", () => {
    const a = range(1, 0, 80, 1);
    const b = range(2, 9, 30, 2);
    const [ra, rb] = rebucketManyToProductionDays([a, b], cut);
    expect(ra).toEqual(rebucketToProductionDays(a, cut));
    expect(rb).toEqual(rebucketToProductionDays(b, cut));
  });
});

describe("production months (F-1c)", () => {
  const pkt2 = (m: number, d: number, h: number) => Date.UTC(2026, m - 1, d, h) - SITE_OFFSET_MS;

  it("starts the month on the 1st at the day start", () => {
    expect(productionMonthBucketStarts(cut, pkt2(11, 15, 12), pkt2(12, 3, 12))).toEqual([
      pkt2(11, 1, 6),
      pkt2(12, 1, 6),
    ]);
    expect(productionMonthBucketStarts(cut, pkt2(12, 3, 12), pkt2(12, 3, 12))).toEqual([]);
    // a window that ends exactly at a month start does not open the next month
    expect(productionMonthBucketStarts(cut, pkt2(11, 1, 6), pkt2(12, 1, 6))).toEqual([pkt2(11, 1, 6)]);
  });

  it("adds the hours of a month up from the 1st 06:00 to the next 1st 06:00", () => {
    const hours = Array.from({ length: 61 * 24 }, (_, i) => hour(pkt2(11, 1, 6) + i * 3_600_000, 1));
    const [out] = rebucketManyToProductionPeriods([hours], cut, "month");
    expect(out!.map((b) => [b.ts, b.energyKwh, b.complete])).toEqual([
      [new Date(pkt2(11, 1, 6)).toISOString(), 30 * 24, true],
      [new Date(pkt2(12, 1, 6)).toISOString(), 31 * 24, true],
    ]);
  });

  it("the hours before the 1st at 06:00 belong to the month before", () => {
    const [out] = rebucketManyToProductionPeriods([[hour(pkt2(12, 1, 5), 3), hour(pkt2(12, 1, 6), 4)]], cut, "month");
    expect(out!.map((b) => [b.ts, b.energyKwh])).toEqual([
      [new Date(pkt2(11, 1, 6)).toISOString(), 3],
      [new Date(pkt2(12, 1, 6)).toISOString(), 4],
    ]);
  });
});
