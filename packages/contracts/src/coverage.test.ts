import { describe, expect, it } from "vitest";
import { buildCoverage, combineCoverage, coverageNote, remainderOf, type CoverageMeter } from "./coverage";
import { planNodeEnergy, type BalanceNode } from "./nodeEnergy";

const meters = (missing: [string, "communication_lost" | "no_data" | null][], total: number) => {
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
      "data from 4 of 5 meters (Feeder C: communication lost)",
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
      "data from 0 of 1 meter (Main: communication lost)",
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
      "data from 3 of 6 meters (Feeder C: communication lost, Feeder D: no data in period, Feeder E)",
    );
  });

  it("switches to the short form above 3 missing", () => {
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
      "data from 2 of 6 meters (4 missing: Feeder C, Feeder D, Feeder E, …)",
    );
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
