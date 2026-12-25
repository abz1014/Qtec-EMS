import { describe, expect, it } from "vitest";
import {
  calcDemand,
  DEFAULT_DEMAND_SETUP,
  demandBuckets,
  demandIntervals,
  demandLabel,
  demandLeadMs,
  demandPctOfContract,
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
    expect(demandText("Max demand", 0.4, 0)).toBe("Max demand 0.4 kW");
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
    // every window that ENDS in the range; the 29 that start before it have no minutes here
    expect(r.total).toBe(60);
    expect(r.peak).toMatchObject({ kw: 90, startMs: T0 + 30 * MIN });
    expect(r.skipped).toBe(29);
  });
  it("no incomer: nothing is measured", () => {
    const r = calcDemand([], 0, DEFAULT_DEMAND_SETUP, T0, T0 + 60 * MIN, now);
    expect(r.peak).toBeNull();
    expect(r.skipped).toBe(2);
  });
});

describe("utilityIncomerDeviceIds", () => {
  const n = (id: string, parentId: string | null, kind: HierarchyKind, deviceId: string | null = null, isTotal = false, supplyType?: SupplyType) => ({
    id, parentId, kind, name: `Name ${id}`, deviceId, isTotal, ...(supplyType ? { supplyType } : {}),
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
  it("never makes a branch up from its feeders: it is listed as without a Total", () => {
    const nodes = [
      n("site", null, "site"),
      n("u", "site", "supply"),
      n("iu", "u", "meter", "D-U", true),
      n("a", "site", "area"),
      n("m1", "a", "meter", "D-1"),
      n("m2", "a", "meter", "D-2"),
    ];
    expect(utilityIncomerDeviceIds(nodes)).toMatchObject({
      utility: ["D-U"],
      unmetered: [{ nodeId: "a", name: "Name a" }],
    });
    // nothing live left below: not a missing branch
    expect(utilityIncomerDeviceIds(nodes, new Set(["D-1", "D-2"])).unmetered).toEqual([]);
  });
  it("of two Totals in one place the one with a retirement date is in service until that date", () => {
    const nodes = [
      n("site", null, "site"),
      n("new", "site", "meter", "D-NEW", true),
      n("old", "site", "meter", "D-OLD", true),
    ];
    expect(utilityIncomerDeviceIds(nodes, new Set(), new Set(["D-OLD"])).utility).toEqual(["D-OLD"]);
    expect(utilityIncomerDeviceIds(nodes, new Set(["D-OLD"])).utility).toEqual(["D-NEW"]);
  });
  it("says when a counted Total sits above a generator supply", () => {
    const nodes = [
      n("site", null, "site"),
      n("t", "site", "meter", "D-T", true),
      n("g", "site", "supply", null, false, "generator"),
    ];
    expect(utilityIncomerDeviceIds(nodes).mixed).toEqual([{ deviceId: "D-T", supplyType: "generator" }]);
  });
});

describe("a node asked for on its own (answers 21, 20 and 133)", () => {
  const n = (id: string, parentId: string | null, kind: HierarchyKind, deviceId: string | null = null, isTotal = false) => ({
    id, parentId, kind, name: `Name ${id}`, deviceId, isTotal,
  });
  const nodes = [
    n("site", null, "site"),
    n("s", "site", "supply"),
    n("t1", "s", "transformer"),
    n("i1", "t1", "meter", "D-1", true),
    n("t2", "s", "transformer"),
    n("i2", "t2", "meter", "D-2", true),
    n("a", "site", "area"),
    n("f", "a", "feeder"),
    n("if", "f", "meter", "D-F", true),
  ];
  const of = (id: string) => utilityIncomerDeviceIds(nodes, new Set(), new Set(), id);
  it("adds the incomers of a supply, and reads an area with its own Total from that meter", () => {
    expect(of("s").utility).toEqual(["D-1", "D-2"]);
    expect(of("f").utility).toEqual(["D-F"]);
  });
  it("gives an area without its own Total no figure, even when everything below has one", () => {
    expect(of("a")).toMatchObject({ utility: [], unmetered: [{ nodeId: "a", name: "Name a" }] });
  });
  it("shows a share of the contract for the whole site only", () => {
    expect(demandPctOfContract({ kind: "site" }, 450, 500)).toBe(90);
    expect(demandPctOfContract({ kind: "node", nodeId: "a" }, 450, 500)).toBeNull();
    expect(demandPctOfContract({ kind: "meter", deviceId: "D-1" }, 450, 500)).toBeNull();
    expect(demandPctOfContract({ kind: "site" }, 450, null)).toBeNull();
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

describe("windows of time", () => {
  const now = T0 + 24 * 60 * MIN;
  const sliding = { intervalMin: 30, method: "sliding" } as const;
  const midnight = T0 + 60 * MIN;
  // quiet, then 15 busy minutes on each side of "midnight"
  const data = [
    ...minutes(T0, 45, 1),
    ...minutes(T0 + 45 * MIN, 30, 3),
    ...minutes(T0 + 75 * MIN, 45, 1),
  ];
  const all = demandIntervals(data, 1, sliding, T0 + 30 * MIN, T0 + 120 * MIN, now);
  it("a sliding window over midnight belongs to the day it ends in (answer 20)", () => {
    const before = summarizeDemand(all, "sliding", T0 + 30 * MIN, midnight);
    const after = summarizeDemand(all, "sliding", midnight, T0 + 120 * MIN);
    // 00:45-01:15 is all busy and ends after midnight
    expect(after.peak).toMatchObject({ kw: 180, startMs: T0 + 45 * MIN, endMs: T0 + 75 * MIN });
    expect(before.peak).toMatchObject({ kw: 120, endMs: midnight });
    expect(before.total + after.total).toBe(intervalsInWindow(all, "sliding", T0 + 30 * MIN, T0 + 120 * MIN).length);
  });
  it("a window of a longer read gives the same figure as the window read alone", () => {
    expect(demandLeadMs(sliding)).toBe(29 * MIN);
    const lead = data.filter((x) => x.ms >= midnight - demandLeadMs(sliding));
    const alone = calcDemand(lead, 1, sliding, midnight, T0 + 120 * MIN, now);
    expect(summarizeDemand(all, "sliding", midnight, T0 + 120 * MIN)).toEqual(alone);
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

describe("demandIntervals against a plain sum over the minutes", () => {
  it("gives the same figures for random gaps, both methods and lengths", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const start = Date.parse("2026-11-01T00:00:00Z");
    const minutes = Array.from({ length: 2000 }, (_, i) => ({
      ms: start + i * 60_000,
      kwh: random(100_000) / 1000,
      nOk: random(200) === 0 ? 0 : 1,
    })).filter(() => random(150) !== 0);
    const byMs = new Map(minutes.filter((m) => m.nOk === 1).map((m) => [m.ms, m.kwh]));
    let measured = 0;
    for (const intervalMin of [15, 30] as const) {
      for (const method of ["fixed", "sliding"] as const) {
        const from = start + 17 * 60_000 + 30_000;
        const got = demandIntervals(minutes, 1, { intervalMin, method }, from, start + 1900 * 60_000, start + 10 ** 9);
        for (const i of got) {
          let sum: number | null = 0;
          for (let t = i.startMs; t < i.endMs; t += 60_000) {
            const v = byMs.get(t);
            if (v === undefined) sum = null;
            else if (sum !== null) sum += v;
          }
          expect(i.kw).toBe(sum === null ? null : (sum * 60) / intervalMin);
          if (sum !== null) measured++;
        }
      }
    }
    expect(measured).toBeGreaterThan(500);
  });
});

describe("equal peaks", () => {
  it("the earliest wins when two peaks differ only in the last bits", () => {
    const at = (n: number, kw: number) => ({
      startMs: n * 1_800_000,
      endMs: (n + 1) * 1_800_000,
      kw,
      pending: false,
    });
    const calc = summarizeDemand([at(0, 0.3), at(1, 0.1 + 0.2)], "fixed", 0, 3_600_000);
    expect(calc.peak!.startMs).toBe(0);
    const higher = summarizeDemand([at(0, 0.3), at(1, 0.300001)], "fixed", 0, 3_600_000);
    expect(higher.peak!.startMs).toBe(1_800_000);
  });
});
