import { describe, expect, it } from "vitest";
import { planBalance, planNodeEnergy, type BalanceNode } from "./nodeEnergy";

type K = "site" | "supply" | "transformer" | "meter" | "area" | "feeder";
const n = (
  id: string,
  parentId: string | null,
  kind: K,
  deviceId: string | null = null,
  isTotal = false,
): BalanceNode => ({ id, parentId, kind, deviceId, isTotal, name: id.toUpperCase() });

const amt: Record<string, number> = {
  T: 200,
  I1: 100,
  A: 90,
  I2: 60,
  B: 55,
};
const of = (d: string) => (d in amt ? { total: amt[d]!, complete: true } : undefined);

// site Total T; supply -> tx1 (incomer I1, feeder A) and tx2 (incomer I2, feeder B)
const withOwnTotal = [
  n("s", null, "site"),
  n("t", "s", "meter", "T", true),
  n("sup", "s", "supply"),
  n("tx1", "sup", "transformer"),
  n("i1", "tx1", "meter", "I1", true),
  n("a", "tx1", "meter", "A"),
  n("tx2", "sup", "transformer"),
  n("i2", "tx2", "meter", "I2", true),
  n("b", "tx2", "meter", "B"),
];

describe("own Total plus transformer incomers", () => {
  it("the own Total is the node; incomers are never children", () => {
    expect(planNodeEnergy(withOwnTotal, of).get("s")).toMatchObject({
      basis: "total_meter",
      total: 200,
      childrenTotal: 145,
      unmeteredTotal: 55,
    });
    const p = planBalance(withOwnTotal, "s")!;
    expect(p.incomer).toMatchObject({ nodeId: "t", deviceIds: ["T"] });
    expect(p.children.map((c) => c.nodeId)).toEqual(["a", "b"]);
  });
  it("an area with its own Total and a transformer incomer has the same shape", () => {
    const nodes = [
      n("s", null, "site"),
      n("ar", "s", "area"),
      n("t", "ar", "meter", "T", true),
      n("tx1", "ar", "transformer"),
      n("i1", "tx1", "meter", "I1", true),
      n("a", "tx1", "meter", "A"),
    ];
    expect(planNodeEnergy(nodes, of).get("ar")).toMatchObject({
      total: 200,
      childrenTotal: 90,
      unmeteredTotal: 110,
    });
    expect(planBalance(nodes, "ar")!.children.map((c) => c.nodeId)).toEqual(["a"]);
  });
  it("without an own Total the transformers add up and nested incomers are excluded", () => {
    const nodes = [
      n("s", null, "site"),
      n("sup", "s", "supply"),
      n("tx1", "sup", "transformer"),
      n("i1", "tx1", "meter", "I1", true),
      n("tx1b", "tx1", "transformer"),
      n("inner", "tx1b", "meter", "I2", true),
      n("a", "tx1b", "meter", "A"),
    ];
    expect(planNodeEnergy(nodes, of).get("s")).toMatchObject({
      total: 100,
      childrenTotal: 90,
      unmeteredTotal: 10,
    });
    expect(planBalance(nodes, "s")!.children.map((c) => c.nodeId)).toEqual(["a"]);
  });
});

describe("retired meters in the planner", () => {
  const retired = (...ids: string[]) => ({ retired: new Set(ids) });
  it("a retired own Total falls back to what is below, like the web resolver", () => {
    const p = planNodeEnergy(withOwnTotal, of, retired("T")).get("s")!;
    expect(p).toMatchObject({ basis: "total_meter", total: 160, childrenTotal: 145 });
    expect(planBalance(withOwnTotal, "s", retired("T"))!.incomer).toMatchObject({
      kind: "children_sum",
      deviceIds: ["I1", "I2"],
    });
  });
  it("a retired incomer is not used: its transformer falls back to its meters", () => {
    const p = planNodeEnergy(withOwnTotal, of, retired("T", "I2")).get("s")!;
    expect(p).toMatchObject({ total: 100 + 55, childrenTotal: 145 });
    const b = planBalance(withOwnTotal, "s", retired("T", "I2"))!;
    expect(b.incomer!.deviceIds).toEqual(["I1", "B"]);
    expect(b.children.map((c) => c.nodeId)).toEqual(["a", "b"]);
  });
  it("a retired plain meter is never a child", () => {
    expect(planBalance(withOwnTotal, "s", retired("B"))!.children.map((c) => c.nodeId)).toEqual([
      "a",
    ]);
  });
});
