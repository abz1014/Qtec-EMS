import { describe, expect, it } from "vitest";
import {
  PERIOD_PRESETS,
  SITE_OFFSET_MS,
  bucketStarts,
  resolvePeriod,
  siteMidnight,
  siteParts,
  toSiteIso,
} from "./periods";

/** Epoch ms of a site-local (PKT) wall-clock time. */
const pkt = (y: number, m: number, d: number, h = 0, min = 0) =>
  Date.UTC(y, m - 1, d, h, min) - SITE_OFFSET_MS;
const iso = toSiteIso;

describe("existing presets are unchanged", () => {
  const now = pkt(2026, 12, 3, 21, 15);
  it("today over yesterday", () => {
    const r = resolvePeriod("today_over_yesterday", now);
    expect(iso(r.current.from)).toBe("2026-12-03T00:00:00+05:00");
    expect(iso(r.previous!.from)).toBe("2026-12-02T00:00:00+05:00");
    expect(r.grain).toBe("hour");
    expect(r.buckets).toHaveLength(24);
    expect(r.inProgressIndex).toBe(21);
  });
  it("last 30 days ends tomorrow 00:00 and has 30 day buckets", () => {
    const r = resolvePeriod("last_30d", now);
    expect(iso(r.current.from)).toBe("2026-11-04T00:00:00+05:00");
    expect(iso(r.current.to)).toBe("2026-12-04T00:00:00+05:00");
    expect(r.buckets).toHaveLength(30);
    expect(r.previous).toBeNull();
  });
});

describe("this_week_over_last is an alias of week_over_week", () => {
  it("gives identical ranges (weeks start Monday)", () => {
    const now = pkt(2026, 12, 3, 21, 15); // Thursday
    const a = resolvePeriod("week_over_week", now);
    const b = resolvePeriod("this_week_over_last", now);
    expect(iso(b.current.from)).toBe("2026-11-30T00:00:00+05:00");
    expect(b.current).toEqual(a.current);
    expect(b.previous).toEqual(a.previous);
    expect(b.grain).toBe("day");
    expect(b.label).toBe("This week over last week");
  });
});

describe("last_month", () => {
  it("covers the previous calendar month with day buckets and a month-before comparison", () => {
    const r = resolvePeriod("last_month", pkt(2026, 12, 3, 21, 15), "previous");
    expect(iso(r.current.from)).toBe("2026-11-01T00:00:00+05:00");
    expect(iso(r.current.to)).toBe("2026-12-01T00:00:00+05:00");
    expect(r.buckets).toHaveLength(30);
    expect(iso(r.previous!.from)).toBe("2026-10-01T00:00:00+05:00");
    expect(r.inProgressIndex).toBe(-1);
  });
  it("in January it is December of the previous year", () => {
    const r = resolvePeriod("last_month", pkt(2027, 1, 15, 12));
    expect(iso(r.current.from)).toBe("2026-12-01T00:00:00+05:00");
    expect(iso(r.current.to)).toBe("2027-01-01T00:00:00+05:00");
    expect(r.buckets).toHaveLength(31);
  });
  it("handles a leap February", () => {
    const r = resolvePeriod("last_month", pkt(2028, 3, 1, 0, 0));
    expect(iso(r.current.from)).toBe("2028-02-01T00:00:00+05:00");
    expect(r.buckets).toHaveLength(29);
  });
});

describe("month edges in PKT", () => {
  it("23:59 on the last day of the month is still that month", () => {
    const r = resolvePeriod("this_month", pkt(2026, 11, 30, 23, 59));
    expect(iso(r.current.from)).toBe("2026-11-01T00:00:00+05:00");
    expect(r.inProgressIndex).toBe(29);
  });
  it("00:00 on the 1st is the new month", () => {
    const r = resolvePeriod("this_month", pkt(2026, 12, 1, 0, 0));
    expect(iso(r.current.from)).toBe("2026-12-01T00:00:00+05:00");
    expect(r.inProgressIndex).toBe(0);
    expect(iso(r.current.to)).toBe("2027-01-01T00:00:00+05:00");
  });
  it("an instant that is still yesterday in UTC but already tomorrow in PKT uses the PKT date", () => {
    // 2026-12-31 20:00 UTC = 2027-01-01 01:00 PKT
    const now = Date.UTC(2026, 11, 31, 20, 0);
    expect(siteParts(now)).toMatchObject({ y: 2027, m: 0, d: 1 });
    const r = resolvePeriod("this_month", now);
    expect(iso(r.current.from)).toBe("2027-01-01T00:00:00+05:00");
    const y = resolvePeriod("this_year", now);
    expect(iso(y.current.from)).toBe("2027-01-01T00:00:00+05:00");
  });
});

describe("this_year", () => {
  it("is January to December with month buckets and last year as the previous range", () => {
    const r = resolvePeriod("this_year", pkt(2026, 12, 3, 21, 15), "previous");
    expect(r.grain).toBe("month");
    expect(iso(r.current.from)).toBe("2026-01-01T00:00:00+05:00");
    expect(iso(r.current.to)).toBe("2027-01-01T00:00:00+05:00");
    expect(r.buckets).toHaveLength(12);
    expect(r.buckets[0]).toBe(pkt(2026, 1, 1));
    expect(r.buckets[11]).toBe(pkt(2026, 12, 1));
    expect(r.inProgressIndex).toBe(11);
    expect(iso(r.previous!.from)).toBe("2025-01-01T00:00:00+05:00");
  });
  it("has no previous range unless asked", () => {
    expect(resolvePeriod("this_year", pkt(2026, 6, 1)).previous).toBeNull();
  });
});

describe("last_12m_over_prev", () => {
  it("is 12 rolling calendar months ending with the current month, over the 12 before", () => {
    const r = resolvePeriod("last_12m_over_prev", pkt(2026, 12, 3, 21, 15));
    expect(r.grain).toBe("month");
    expect(iso(r.current.from)).toBe("2026-01-01T00:00:00+05:00");
    expect(iso(r.current.to)).toBe("2027-01-01T00:00:00+05:00");
    expect(r.buckets).toHaveLength(12);
    expect(iso(r.previous!.from)).toBe("2025-01-01T00:00:00+05:00");
    expect(iso(r.previous!.to)).toBe("2026-01-01T00:00:00+05:00");
    expect(r.previous).not.toBeNull();
  });
  it("rolls across the year boundary", () => {
    const r = resolvePeriod("last_12m_over_prev", pkt(2026, 3, 15, 12));
    expect(iso(r.current.from)).toBe("2025-04-01T00:00:00+05:00");
    expect(iso(r.current.to)).toBe("2026-04-01T00:00:00+05:00");
    expect(iso(r.previous!.from)).toBe("2024-04-01T00:00:00+05:00");
    expect(r.inProgressIndex).toBe(11);
    expect(r.buckets.map((b) => siteParts(b).m)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 0, 1, 2]);
  });
});

describe("bucketStarts month grain", () => {
  it("returns calendar month starts inside [from, to)", () => {
    const b = bucketStarts(pkt(2026, 11, 1), pkt(2027, 2, 1), "month");
    expect(b.map(iso)).toEqual([
      "2026-11-01T00:00:00+05:00",
      "2026-12-01T00:00:00+05:00",
      "2027-01-01T00:00:00+05:00",
    ]);
  });
});

describe("every preset", () => {
  it.each(PERIOD_PRESETS)("%s resolves with ordered, contiguous buckets", (preset) => {
    const r = resolvePeriod(preset, pkt(2026, 12, 3, 21, 15), "previous");
    expect(r.current.to).toBeGreaterThan(r.current.from);
    expect(r.previous!.to).toBeGreaterThan(r.previous!.from);
    expect(r.buckets[0]).toBe(r.current.from);
    for (let i = 1; i < r.buckets.length; i++) expect(r.buckets[i]!).toBeGreaterThan(r.buckets[i - 1]!);
    expect(siteMidnight(2026, 11, 3)).toBe(pkt(2026, 12, 3));
  });
});
