import { describe, expect, it } from "vitest";
import {
  calcDemand,
  DEFAULT_DEMAND_SETUP,
  demandBuckets,
  demandIntervals,
  demandLabel,
  demandRetiredIds,
  intervalsInWindow,
  summarizeDemand,
  demandText,
  utilityIncomerDeviceIds,
  type DemandMinute,
} from "./demand";
import type { HierarchyKind, SupplyType } from "./hierarchy";

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 1, 0, 0); // 00:00, aligned to every block
const minutes = (from: number, count: number, kwhPerMin: number, nOk = 1): DemandMinute[] =>
  Array.from({ length: count }, (_, i) => ({ ms: from + i * MIN, kwh: kwhPerMin, nOk }));

describe("demandLabel and demandText", () => {
  it("builds the label from the setup", () => {
    expect(demandLabel(DEFAULT_DEMAND_SETUP, "Max demand today")).toBe("Max demand today (30-min)");
    expect(demandLabel({ intervalMin: 15, method: "sliding" }, "Max demand")).toBe("Max demand (15-min sliding)");
  });
  it("says how many intervals were not measured", () => {
    expect(demandText("Max demand", 512.2, 3)).toBe("Max demand 512.2 kW (3 intervals not measured)");
    expect(demandText("Max demand", 512, 1)).toBe("Max demand 512.0 kW (1 interval not measured)");
    expect(demandText("Max demand", 512, 0)).toBe("Max demand 512.0 kW");
    expect(demandText("Max demand", null, 2)).toBe("Max demand no measured interval (2 intervals not measured)");
  });
});

describe("calcDemand", () => {
  const now = T0 + 24 * 60 * MIN;
  it("30-minute fixed blocks: energy of the block divided by its length", () => {
    // 1 kWh per minute for 60 min = 2 blocks of 30 kWh = 60 kW each; then 2 kWh per minute for 30 min = 120 kW
    const m = [...minutes(T0, 60, 1), ...minutes(T0 + 60 * MIN, 30, 2)];
    const r = calcDemand(m, 1, DEFAULT_DEMAND_SETUP, T0, T0 + 120 * MIN, now);
    expect(r.total).toBe(4);
    expect(r.skipped).toBe(1); // the last block has no minutes
    expect(r.peak).toMatchObject({ kw: 120, startMs: T0 + 60 * MIN });
    expect(r.lastFinished).toMatchObject({ kw: null, startMs: T0 + 90 * MIN });
  });
  it("a block with one estimated or missing minute is skipped, never used", () => {
    const m = minutes(T0, 60, 1).filter((x) => x.ms !== T0 + 10 * MIN);
    const r = calcDemand(m, 1, DEFAULT_DEMAND_SETUP, T0, T0 + 60 * MIN, now);
    expect(r.skipped).toBe(1);
    expect(r.peak).toMatchObject({ kw: 60, startMs: T0 + 30 * MIN });
  });
  it("the sum needs every incomer: a minute with one of two incomers is not measured", () => {
    const m = minutes(T0, 30, 1, 1);
    expect(calcDemand(m, 2, DEFAULT_DEMAND_SETUP, T0, T0 + 30 * MIN, now).peak).toBeNull();
    expect(calcDemand(minutes(T0, 30, 2, 2), 2, DEFAULT_DEMAND_SETUP, T0, T0 + 30 * MIN, now).peak?.kw).toBe(120);
  });
  it("15-minute blocks", () => {
    const r = calcDemand(minutes(T0, 15, 1), 1, { intervalMin: 15, method: "fixed" }, T0, T0 + 15 * MIN, now);
    expect(r.peak?.kw).toBe(60);
  });
  it("blocks are aligned to the clock: a range that starts mid-block ignores the part block", () => {
    const m = minutes(T0 + 10 * MIN, 80, 1);
    const r = calcDemand(m, 1, DEFAULT_DEMAND_SETUP, T0 + 10 * MIN, T0 + 90 * MIN, now);
    expect(r.total).toBe(2); // 00:30-01:00 and 01:00-01:30; 00:00-00:30 starts before the range
    expect(r.peak?.startMs).toBe(T0 + 30 * MIN);
  });
  it("an unfinished interval is never used", () => {
    const m = minutes(T0, 45, 1);
    const r = calcDemand(m, 1, DEFAULT_DEMAND_SETUP, T0, T0 + 60 * MIN, T0 + 45 * MIN);
    expect(r.total).toBe(1);
    expect(r.lastFinished?.startMs).toBe(T0);
  });
  it("sliding: the window of the last 30 minutes at every minute", () => {
    // 30 quiet minutes then 30 busy ones: the sliding peak is the busy half, positioned at its start
    const m = [...minutes(T0, 30, 0.5), ...minutes(T0 + 30 * MIN, 30, 1.5)];
    const r = calcDemand(m, 1, { intervalMin: 30, method: "sliding" }, T0, T0 + 60 * MIN, now);
    expect(r.total).toBe(31);
    expect(r.peak).toMatchObject({ kw: 90, startMs: T0 + 30 * MIN });
    expect(r.skipped).toBe(0);
  });
  it("no incomer: nothing is measured", () => {
    const r = calcDemand([], 0, DEFAULT_DEMAND_SETUP, T0, T0 + 60 * MIN, now);
    expect(r.peak).toBeNull();
    expect(r.skipped).toBe(2);
  });
});

describe("utilityIncomerDeviceIds", () => {
  const n = (id: string, parentId: string | null, kind: HierarchyKind, deviceId: string | null = null, isTotal = false, supplyType?: SupplyType) => ({
    id, parentId, kind, deviceId, isTotal, ...(supplyType ? { supplyType } : {}),
  });
  const tree = (genType?: SupplyType) => [
    n("site", null, "site"),
    n("u", "site", "supply", null, false, "utility"),
    n("tu", "u", "transformer"),
    n("iu", "tu", "meter", "D-UTIL", true),
    n("g", "site", "supply", null, false, genType),
    n("tg", "g", "transformer"),
    n("ig", "tg", "meter", "D-GEN", true),
  ];
  it("leaves generator and solar incomers out", () => {
    const r = utilityIncomerDeviceIds(tree("generator"));
    expect(r.utility).toEqual(["D-UTIL"]);
    expect(r.excluded).toEqual([{ deviceId: "D-GEN", supplyType: "generator" }]);
    expect(utilityIncomerDeviceIds(tree("solar")).utility).toEqual(["D-UTIL"]);
  });
  it("a supply without a type is utility", () => {
    expect(utilityIncomerDeviceIds(tree()).utility).toEqual(["D-GEN", "D-UTIL"]);
  });
  it("a Total straight under the site counts as utility; retired incomers never count", () => {
    const nodes = [n("site", null, "site"), n("t", "site", "meter", "D-T", true)];
    expect(utilityIncomerDeviceIds(nodes).utility).toEqual(["D-T"]);
    expect(utilityIncomerDeviceIds(nodes, new Set(["D-T"])).utility).toEqual([]);
  });
});

describe("pending intervals", () => {
  const m = minutes(T0, 30, 1);
  const at = (nowMin: number, settle?: number) =>
    calcDemand(m, 1, DEFAULT_DEMAND_SETUP, T0, T0 + 60 * MIN, T0 + nowMin * MIN, settle);
  it("a just-ended interval without its minutes is pending, not skipped; lastFinished is the settled one", () => {
    const r = at(61);
    expect(r).toMatchObject({ total: 2, skipped: 0, pending: 1 });
    expect(r.lastFinished).toMatchObject({ startMs: T0, kw: 60 });
  });
  it("after the settle time it is not measured", () => {
    expect(at(69)).toMatchObject({ skipped: 0, pending: 1 });
    const r = at(70);
    expect(r).toMatchObject({ skipped: 1, pending: 0 });
    expect(r.lastFinished).toMatchObject({ startMs: T0 + 30 * MIN, kw: null });
  });
  it("a complete interval is used at once; settle 0 means nothing is waited for", () => {
    expect(at(30).peak?.kw).toBe(60);
    expect(at(61, 0)).toMatchObject({ skipped: 1, pending: 0 });
  });
});

describe("windows", () => {
  const now = T0 + 24 * 60 * MIN;
  const all = demandIntervals(minutes(T0, 120, 1), 1, { intervalMin: 30, method: "sliding" }, T0, T0 + 120 * MIN, now);
  it("an interval belongs to a window only when it lies wholly inside it (sliding across the edge: neither)", () => {
    const first = intervalsInWindow(all, T0, T0 + 60 * MIN);
    const second = intervalsInWindow(all, T0 + 60 * MIN, T0 + 120 * MIN);
    expect([first.length, second.length, all.length]).toEqual([31, 31, 91]);
  });
  it("a window of a longer read gives the same figure as the window read alone", () => {
    const alone = calcDemand(minutes(T0 + 60 * MIN, 60, 1), 1, { intervalMin: 30, method: "sliding" }, T0 + 60 * MIN, T0 + 120 * MIN, now);
    expect(summarizeDemand([all], T0 + 60 * MIN, T0 + 120 * MIN)).toEqual(alone);
  });
  it("hours, days and months of the site clock (UTC+5), cut to the range", () => {
    const from = Date.UTC(2026, 10, 29, 20, 0); // 30 Nov 01:00 at the site
    const to = Date.UTC(2026, 11, 1, 20, 0); // 2 Dec 01:00
    const dec1 = Date.UTC(2026, 10, 30, 19, 0);
    expect(demandBuckets("month", from, to)).toEqual([
      { fromMs: from, toMs: dec1 },
      { fromMs: dec1, toMs: to },
    ]);
    expect(demandBuckets("day", from, to).map((w) => w.toMs)).toEqual([dec1, dec1 + 24 * 60 * MIN, to]);
    expect(demandBuckets("hour", from, from + 90 * MIN)).toHaveLength(2);
  });
});

describe("sum of meter peaks", () => {
  const now = T0 + 24 * 60 * MIN;
  const meter = (quietFirst: boolean) =>
    demandIntervals(
      [...minutes(T0, 30, quietFirst ? 1 : 2), ...minutes(T0 + 30 * MIN, 30, quietFirst ? 3 : 1)],
      1,
      DEFAULT_DEMAND_SETUP,
      T0,
      T0 + 60 * MIN,
      now,
    );
  it("adds each meter's own peak and gives no time or last interval", () => {
    const r = summarizeDemand([meter(true), meter(false)], T0, T0 + 60 * MIN);
    expect(r.peak).toEqual({ kw: 300, startMs: null, endMs: null });
    expect(r.lastFinished).toBeNull();
    expect(r).toMatchObject({ total: 2, skipped: 0 });
  });
  it("a meter with no measured interval gives no partial sum", () => {
    const none = demandIntervals([], 1, DEFAULT_DEMAND_SETUP, T0, T0 + 60 * MIN, now);
    const r = summarizeDemand([meter(true), none], T0, T0 + 60 * MIN);
    expect(r.peak).toBeNull();
    expect(r.skipped).toBe(2);
  });
});

describe("demandRetiredIds", () => {
  const d = [{ id: "a", enabled: false, retiredAt: "2026-12-10T00:00:00Z" }];
  it("leaves a retired meter out only of windows it counts nothing in", () => {
    expect(demandRetiredIds(d, new Date("2026-12-11T00:00:00Z"), new Date("2026-12-12T00:00:00Z")).has("a")).toBe(true);
    expect(demandRetiredIds(d, new Date("2026-12-09T00:00:00Z"), new Date("2026-12-12T00:00:00Z")).has("a")).toBe(false);
  });
});
