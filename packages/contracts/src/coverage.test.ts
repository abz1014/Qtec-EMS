import { describe, expect, it } from "vitest";
import {
  buildCoverage,
  combineCoverage,
  coverageFromIds,
  coverageNote,
  coverageNoteFull,
  coverageShare,
  ENERGY_JOB_INTERVAL_MIN,
  ENERGY_SETTLE_MIN,
  coverageState,
  isIncomplete,
  remainderOf,
  type CoverageMeter,
  type MissingReason,
} from "./coverage";
import { planNodeEnergy, type BalanceNode } from "./nodeEnergy";

const meters = (missing: [string, MissingReason | null][], total: number) => {
  const list: CoverageMeter[] = missing.map(([name, reason]) => ({
    name,
    hasData: false,
    reason,
  }));
  for (let i = list.length; i < total; i++) list.push({ name: `M${i}`, hasData: true });
  return buildCoverage(list);
};

describe("coverageNote", () => {
  it("is null when nothing is missing, or there is no coverage", () => {
    expect(coverageNote(meters([], 5))).toBeNull();
    expect(coverageNote(null)).toBeNull();
    expect(coverageNote(undefined)).toBeNull();
    expect(coverageNote(buildCoverage([]))).toBeNull();
  });

  it("names one missing meter with its reason (exact owner wording)", () => {
    expect(coverageNote(meters([["Feeder C", "communication_lost"]], 5))).toBe(
      "data from 4 of 5 meters (Feeder C: comm lost)",
    );
    expect(coverageNote(meters([["Feeder C", "no_data"]], 5))).toBe(
      "data from 4 of 5 meters (Feeder C: no data in period)",
    );
  });

  it("names the meter alone when the reason is unknown; says 'meter' for one", () => {
    expect(coverageNote(meters([["Feeder C", null]], 5))).toBe(
      "data from 4 of 5 meters (Feeder C)",
    );
    expect(coverageNote(meters([["Main", "communication_lost"]], 1))).toBe(
      "data from 0 of 1 meter (Main: comm lost)",
    );
  });

  it("lists up to 3 missing meters with their reasons", () => {
    const c = meters(
      [
        ["Feeder C", "communication_lost"],
        ["Feeder D", "no_data"],
        ["Feeder E", null],
      ],
      6,
    );
    expect(coverageNote(c)).toBe(
      "data from 3 of 6 meters (Feeder C: comm lost, Feeder D: no data in period, Feeder E)",
    );
  });

  it("names the first 3 with their reasons, then '+N more' (owner answer 9)", () => {
    const c = meters(
      [
        ["Feeder C", "communication_lost"],
        ["Feeder D", null],
        ["Feeder E", null],
        ["Feeder F", null],
      ],
      6,
    );
    expect(coverageNote(c)).toBe(
      "data from 2 of 6 meters (Feeder C: comm lost, Feeder D, Feeder E, +1 more)",
    );
  });
});

describe("coverage states and reasons (F-10)", () => {
  it("three states by share of the period (answer 19)", () => {
    expect(coverageState(0)).toBe("no_data");
    expect(coverageState(0.5)).toBe("missing");
    expect(coverageState(0.899)).toBe("missing");
    expect(coverageState(0.9)).toBe("partial");
    expect(coverageState(0.999)).toBe("partial");
    expect(coverageState(1)).toBe("full");
  });

  it("short reasons and 'Setup incomplete: ...' wording (answers 11, 22, 44)", () => {
    expect(coverageNote(meters([["F", "no_energy_reading"]], 3))).toBe(
      "data from 2 of 3 meters (F: no energy reading)",
    );
    expect(coverageNote(meters([["F", "setup_no_tag"]], 3))).toBe(
      "data from 2 of 3 meters (F: setup incomplete: no energy tag)",
    );
    expect(coverageNote(meters([["F", "setup_unit"]], 3))).not.toContain("comm");
  });

  it("a meter under 90% of the period is missing, 90 to 95% is only low, 95% and up is fine (answers 18, 19)", () => {
    const c = buildCoverage([
      { id: "a", name: "A", hasData: true, pct: 1 },
      { id: "b", name: "B", hasData: true, pct: 0.96 },
      { id: "c", name: "C", hasData: true, pct: 0.93 },
      { id: "d", name: "D", hasData: true, pct: 0.62 },
      { id: "e", name: "E", hasData: false, reason: "communication_lost" },
      { id: "f", name: "F", hasData: true },
    ]);
    expect(c.expected).toBe(6);
    expect(c.missing.map((m) => m.id)).toEqual(["d", "e"]);
    expect(c.low?.map((m) => m.id)).toEqual(["c"]);
    expect(c.withData).toBe(4);
    expect(coverageNote(c)).toBe(
      "data from 4 of 6 meters (D: 62% of period, E: comm lost, C: 93% of period)",
    );
    expect(coverageNoteFull(c)).toEqual(["D: 62% of period", "E: comm lost", "C: 93% of period"]);
  });

  it("missing and low meters together share the 3 names and one '+N more' (nothing is hidden)", () => {
    const c = buildCoverage([
      { id: "a", name: "A", hasData: false },
      { id: "b", name: "B", hasData: false },
      { id: "c", name: "C", hasData: true, pct: 0.92 },
      { id: "d", name: "D", hasData: true, pct: 0.93 },
      { id: "e", name: "E", hasData: true, pct: 1 },
    ]);
    expect(coverageNote(c)).toBe("data from 3 of 5 meters (A, B, C: 92% of period, +1 more)");
    expect(coverageNoteFull(c)).toEqual(["A", "B", "C: 92% of period", "D: 93% of period"]);
  });

  it("the share is floored, never rounded up to look better", () => {
    const c = buildCoverage([{ id: "a", name: "A", hasData: true, pct: 0.8999 }]);
    expect(coverageNote(c)).toBe("data from 0 of 1 meter (A: 89% of period)");
    expect(coverageNote(buildCoverage([{ name: "B", hasData: true, pct: 0.949 }]))).toBe(
      "incomplete data (B: 94% of period)",
    );
  });

  it("only low meters: the note says incomplete data, and a remainder is a dash", () => {
    const c = buildCoverage([
      { id: "a", name: "A", hasData: true, pct: 1 },
      { id: "c", name: "C", hasData: true, pct: 0.93 },
    ]);
    expect(isIncomplete(c)).toBe(true);
    expect(coverageNote(c)).toBe("incomplete data (C: 93% of period)");
    expect(remainderOf(100, 60, c)).toBeNull();
    expect(remainderOf(100, 60, buildCoverage([{ name: "A", hasData: true, pct: 0.95 }]))).toBe(40);
  });

  it("a meter without a measured share keeps the old rule: it has data or it does not", () => {
    expect(buildCoverage([{ name: "A", hasData: true }]).missing).toEqual([]);
    expect(coverageNoteFull(buildCoverage([{ name: "A", hasData: true }]))).toBeNull();
  });

  it("coverageFromIds follows the planner: missing, low, shares and reasons", () => {
    const c = coverageFromIds(
      { expected: ["a", "b", "c"], missing: ["b"], low: ["c"] },
      (id) => id.toUpperCase(),
      (id) => (id === "b" ? "communication_lost" : null),
      (id) => ({ a: 1, b: 0.4, c: 0.92 })[id] ?? null,
    );
    expect(c?.missing).toEqual([{ id: "b", name: "B", reason: "communication_lost", pct: 0.4 }]);
    expect(c?.low).toEqual([{ id: "c", name: "C", reason: null, pct: 0.92 }]);
    expect(
      coverageFromIds({ expected: ["a"], missing: [], low: ["a"] }, (i) => i)?.low?.map((m) => m.id),
    ).toEqual(["a"]);
  });

  it("combineCoverage keeps low meters once and not when they are also missing", () => {
    const a = buildCoverage([{ id: "x", name: "X", hasData: true, pct: 0.92 }]);
    const b = buildCoverage([
      { id: "x", name: "X", hasData: true, pct: 0.92 },
      { id: "y", name: "Y", hasData: false },
    ]);
    const c = combineCoverage([a, b]);
    expect(c?.low?.map((m) => m.id)).toEqual(["x"]);
    expect(c?.missing.map((m) => m.id)).toEqual(["y"]);
  });
});

describe("buildCoverage", () => {
  it("never counts or lists a retired meter", () => {
    const c = buildCoverage([
      { name: "A", hasData: true },
      { name: "Old", hasData: false, retired: true },
      { name: "B", hasData: false, reason: "no_data" },
    ]);
    expect(c).toEqual({ expected: 2, withData: 1, missing: [{ name: "B", reason: "no_data" }] });
    expect(coverageNote(buildCoverage([{ name: "Old", hasData: false, retired: true }]))).toBeNull();
  });
});

describe("remainderOf", () => {
  it("is a dash (null) when any meter is missing, never an inflated number", () => {
    expect(remainderOf(100, 60, meters([["C", null]], 4))).toBeNull();
    expect(remainderOf(100, 60, meters([], 4))).toBe(40);
    expect(remainderOf(null, 60, meters([], 4))).toBeNull();
    expect(remainderOf(100, null, undefined)).toBeNull();
  });
});

describe("planNodeEnergy coverage", () => {
  const node = (
    id: string,
    parentId: string | null,
    kind: BalanceNode["kind"],
    deviceId: string | null = null,
    isTotal = false,
  ): BalanceNode => ({ id, parentId, kind, deviceId, isTotal, name: id });
  const tree = [
    node("s", null, "site"),
    node("inc", "s", "meter", "D-INC", true),
    node("a", "s", "meter", "D-A"),
    node("b", "s", "meter", "D-B"),
    node("c", "s", "meter", "D-C"),
  ];
  const data: Record<string, number> = { "D-INC": 100, "D-A": 30, "D-B": 20 };
  const of = (d: string) => (d in data ? { total: data[d]!, complete: true } : undefined);

  it("a missing child gives no remainder and names the meter", () => {
    const p = planNodeEnergy(tree, of).get("s")!;
    expect(p.total).toBe(100);
    expect(p.childrenTotal).toBe(50);
    expect(p.unmeteredTotal).toBeNull(); // not the inflated 50
    expect(p.unmeteredCoverage).toEqual({
      expected: ["inc", "a", "b", "c"],
      missing: ["c"],
    });
    expect(p.coverage).toEqual({ expected: ["inc"], missing: [] });
  });

  it("a feeder under 90% of the period is missing, one at 90 to 95% blocks the remainder as low (answers 18, 134)", () => {
    const withShare = (shares: Record<string, number>) => (d: string) =>
      d in data ? { total: data[d]!, complete: true, coverage: shares[d] ?? 1 } : undefined;
    const t = tree.filter((x) => x.id !== "c");
    const full = planNodeEnergy(t, withShare({})).get("s")!;
    expect(full.unmeteredTotal).toBe(50);
    const low = planNodeEnergy(t, withShare({ "D-A": 0.93 })).get("s")!;
    expect(low.unmeteredTotal).toBeNull();
    expect(low.unmeteredCoverage).toEqual({ expected: ["inc", "a", "b"], missing: [], low: ["a"] });
    expect(low.total).toBe(100); // the energy itself is still summed
    const gone = planNodeEnergy(t, withShare({ "D-B": 0.5 })).get("s")!;
    expect(gone.unmeteredTotal).toBeNull();
    expect(gone.unmeteredCoverage?.missing).toEqual(["b"]);
    expect(gone.childrenTotal).toBe(50);
  });

  it("a missing parent Total gives no remainder either", () => {
    const p = planNodeEnergy(tree, (d) => (d === "D-INC" ? undefined : of(d))).get("s")!;
    expect(p.unmeteredTotal).toBeNull();
    expect(p.coverage.missing).toEqual(["inc"]);
  });

  it("without a Total the sum of the meters with data is kept, and the missing are listed", () => {
    const t = tree.filter((x) => x.id !== "inc");
    const p = planNodeEnergy(t, of).get("s")!;
    expect(p.total).toBe(50);
    expect(p.coverage).toEqual({ expected: ["a", "b", "c"], missing: ["c"] });
  });

  it("a retired meter is never expected and never missing; full data has the real remainder", () => {
    const p = planNodeEnergy(tree, of, { retired: new Set(["D-C"]) }).get("s")!;
    expect(p.unmeteredTotal).toBe(50);
    expect(p.unmeteredCoverage).toEqual({ expected: ["inc", "a", "b"], missing: [] });
  });

  it("every child missing: no sum, all listed", () => {
    const t = tree.filter((x) => x.id !== "inc");
    const p = planNodeEnergy(t, () => undefined).get("s")!;
    expect(p.total).toBeNull();
    expect(p.coverage.missing).toEqual(["a", "b", "c"]);
  });
});

describe("combineCoverage", () => {
  it("lists a meter once by its id, even when two meters share a name", () => {
    const a = buildCoverage([
      { id: "n1", name: "Feeder", hasData: false, reason: "no_data" },
      { id: "n2", name: "Feeder", hasData: false, reason: "no_data" },
    ]);
    const b = buildCoverage([{ id: "n1", name: "Feeder", hasData: false, reason: "no_data" }]);
    const c = combineCoverage([a, b, null]);
    expect(c?.missing.map((m) => m.id)).toEqual(["n1", "n2"]);
    expect(combineCoverage([null, undefined])).toBeNull();
  });
});

describe("coverageShare", () => {
  const H = 3_600_000;
  const t0 = Date.parse("2025-03-10T19:00:00Z");
  const hour = (k: number, minutes = 60) => ({ ts: new Date(t0 + k * H), minutes, expectedMinutes: 60 });
  const w = (hours: number, nowHours = 100) => ({ from: t0, to: t0 + hours * H, now: t0 + nowHours * H + 20 * 60_000 });

  it("counts all the minutes of the period, so an hour with no bucket is missing", () => {
    expect(coverageShare([hour(0), hour(1)], w(4))).toBe(0.5);
  });
  it("a bucket never counts more than its own expected minutes (old gaps from before 0021 are under-counted, not over-counted)", () => {
    // 90 minutes in hour 0 cannot make up for 30 in hour 1
    expect(coverageShare([hour(0, 90), hour(1, 30)], w(2))).toBe(0.75);
  });
  it("starts at the later of the period start and the meter's start (enabled_at / first reading, as data health)", () => {
    // the meter started 2 hours in: the first two hours are not missing
    expect(coverageShare([hour(2), hour(3)], { ...w(4), start: t0 + 2 * H })).toBe(1);
    expect(coverageShare([hour(2)], { ...w(4), start: t0 + 2 * H })).toBe(0.5);
    // a start before the period changes nothing
    expect(coverageShare([hour(0), hour(1)], { ...w(4), start: t0 - H })).toBe(0.5);
  });
  it("does not judge the hour in progress; a period not yet judged is null", () => {
    expect(coverageShare([hour(0), hour(1), hour(2, 20)], w(4, 2))).toBe(1);
    expect(coverageShare([], w(4, 0))).toBeNull();
  });

  it("the hour that just ended is not judged for its first 10 minutes (answer D2): 07:03 no, 07:11 yes", () => {
    // 06:00-07:00 is the only hour of the period; its bucket is short (the job has not caught up)
    const at = (hhmm: string) => Date.parse(`2025-03-11T${hhmm}:00Z`);
    const win = (now: number) => ({ from: at("06:00"), to: at("07:00"), now });
    const short = [{ ts: new Date(at("06:00")), minutes: 52, expectedMinutes: 60 }];
    expect(coverageShare(short, win(at("07:03")))).toBeNull();
    expect(coverageShare(short, win(at("07:09")))).toBeNull();
    expect(coverageShare(short, win(at("07:11")))).toBeCloseTo(52 / 60);
  });

  it("buckets from before the start do not count, so they cannot hide a gap after a re-enable (answer D3)", () => {
    const w = { from: t0, to: t0 + 4 * H, now: t0 + 100 * H + 20 * 60_000, start: t0 + 2 * H };
    // data in hours 0-1 (before it was enabled again), nothing in hour 2, data in hour 3: 1 of 2 hours
    expect(coverageShare([hour(0), hour(1), hour(3)], w)).toBe(0.5);
    // estimated gap minutes over the disabled hours count nothing either
    expect(coverageShare([hour(0), hour(1), hour(2)], w)).toBe(0.5);
    // a bucket that straddles the start keeps the minutes after it
    // (30 minutes of hour 1 + hour 2 = 90 of the 150 minutes from 01:30 to 04:00)
    expect(coverageShare([hour(1, 60), hour(2)], { ...w, start: t0 + 1.5 * H })).toBeCloseTo(0.6);
  });

  it("a day bucket of the period in progress cannot count minutes that have not settled yet", () => {
    // day from t0, 10 h elapsed + 20 min: settled to hour 10. The day bucket says 700 minutes covered of 1440
    const day = [{ ts: new Date(t0), minutes: 700, expectedMinutes: 1440 }];
    const w = { from: t0, to: t0 + 24 * H, now: t0 + 10 * H + 20 * 60_000 };
    // only the 600 settled minutes can count: 600 of 600
    expect(coverageShare(day, w)).toBe(1);
    expect(coverageShare([{ ...day[0]!, minutes: 300 }], w)).toBe(0.5);
  });

  it("a retired meter is judged up to its retirement date, to the minute (answers D4 and 89)", () => {
    const w = { from: t0, to: t0 + 4 * H, now: t0 + 100 * H + 20 * 60_000, until: t0 + 2 * H };
    // data for the first two hours only, retired at the end of them: complete
    expect(coverageShare([hour(0), hour(1)], w)).toBe(1);
    // a gap before the retirement is real missing data
    expect(coverageShare([hour(0)], w)).toBe(0.5);
    // retired 30 minutes into hour 1: 90 good minutes of 90
    expect(coverageShare([hour(0), hour(1, 30)], { ...w, until: t0 + 1.5 * H })).toBe(1);
    // a date inside a minute keeps that minute
    expect(coverageShare([hour(0), hour(1, 30)], { ...w, until: t0 + 1.5 * H + 20_000 })).toBe(90 / 91);
  });
});

describe("the settle time follows the energy job", () => {
  it("is two runs of the job (10 minutes today)", () => {
    expect(ENERGY_SETTLE_MIN).toBe(2 * ENERGY_JOB_INTERVAL_MIN);
    expect(ENERGY_SETTLE_MIN).toBe(10);
  });
});

describe("coverageShare: day and month rows cut at the period start (review of #320)", () => {
  const H = 3_600_000;
  it("a row labelled before the period start is measured from the start", () => {
    // a 24 h period from 06:00: the first day row is labelled 00:00 and holds 18 h, the second 6 h
    const day0 = Date.parse("2026-12-01T00:00:00Z");
    const rows = [
      { ts: day0, minutes: 18 * 60, expectedMinutes: 18 * 60 },
      { ts: day0 + 24 * H, minutes: 6 * 60, expectedMinutes: 6 * 60 },
    ];
    expect(coverageShare(rows, { from: day0 + 6 * H, to: day0 + 30 * H, now: day0 + 100 * H })).toBe(1);
  });
  it("a month row from mid-month counts in full", () => {
    const first = Date.parse("2026-11-01T00:00:00Z");
    const from = first + 15 * 24 * H;
    const to = first + 30 * 24 * H;
    const rows = [{ ts: first, minutes: 15 * 1440, expectedMinutes: 15 * 1440 }];
    expect(coverageShare(rows, { from, to, now: to + 100 * H })).toBe(1);
  });
});
