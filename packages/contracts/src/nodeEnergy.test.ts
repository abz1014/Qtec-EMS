import { describe, expect, it } from "vitest";
import {
  incomerDeviceIds,
  totalNodeIdsCovering,
  makeNodeLayout,
  planBalance,
  planNodeEnergy,
  SINGLE_MAIN_TAG_KEYS,
  singleMainMeter,
  type BalanceNode,
  type NodeLike,
} from "./nodeEnergy";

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

describe("incomerDeviceIds", () => {
  const node = (
    id: string,
    parentId: string | null,
    kind: string,
    over: Partial<NodeLike> = {},
  ): NodeLike => ({ id, parentId, kind: kind as NodeLike["kind"], deviceId: null, isTotal: false, ...over });
  const inc = (id: string, parent: string, deviceId: string): NodeLike =>
    node(id, parent, "meter", { deviceId, isTotal: true });

  it("sums two transformers with no site total", () => {
    const nodes = [
      node("site", null, "site"),
      node("t1", "site", "transformer"),
      node("t2", "site", "transformer"),
      inc("i1", "t1", "d1"),
      inc("i2", "t2", "d2"),
    ];
    expect(incomerDeviceIds(nodes, "site")).toEqual(["d1", "d2"]);
    expect(incomerDeviceIds(nodes, "t2")).toEqual(["d2"]);
  });
  it("counts a nested total once: the node own Total wins over incomers below", () => {
    const nodes = [
      node("site", null, "site"),
      inc("main", "site", "d-main"),
      node("t1", "site", "transformer"),
      inc("i1", "t1", "d1"),
    ];
    expect(incomerDeviceIds(nodes, "site")).toEqual(["d-main"]);
  });
  it("leaves out a retired incomer, and a retired Total", () => {
    const nodes = [
      node("site", null, "site"),
      node("t1", "site", "transformer"),
      node("t2", "site", "transformer"),
      inc("i1", "t1", "d1"),
      inc("i2", "t2", "d2"),
    ];
    expect(incomerDeviceIds(nodes, "site", new Set(["d2"]))).toEqual(["d1"]);
    expect(incomerDeviceIds(nodes, "site", new Set(["d1", "d2"]))).toEqual([]);
  });
  it("a single direct Total, a meter node and a node without incomers", () => {
    const nodes = [
      node("site", null, "site"),
      inc("i1", "site", "d1"),
      node("area", "site", "area"),
      node("m", "area", "meter", { deviceId: "d-m" }),
    ];
    expect(incomerDeviceIds(nodes, "site")).toEqual(["d1"]);
    expect(incomerDeviceIds(nodes, "m")).toEqual(["d-m"]);
    // an unmetered area is the sum of its plain meters (same as the energy plan)
    expect(incomerDeviceIds(nodes, "area")).toEqual(["d-m"]);
    expect(incomerDeviceIds([node("site", null, "site"), node("empty", "site", "area")], "empty")).toEqual([]);
  });
  it("mixed tree: a transformer incomer plus a sibling unmetered area of plain meters sums both", () => {
    const nodes = [
      node("site", null, "site"),
      node("t1", "site", "transformer"),
      inc("inc1", "t1", "d-inc1"),
      node("area", "site", "area"),
      node("p1", "area", "meter", { deviceId: "d-p1" }),
      node("p2", "area", "meter", { deviceId: "d-p2" }),
      node("sub", "area", "area"),
      node("p3", "sub", "meter", { deviceId: "d-p3" }),
    ];
    const all = ["d-inc1", "d-p1", "d-p2", "d-p3"];
    expect(incomerDeviceIds(nodes, "site")).toEqual(all);
    // the transformer incomer measures t1 alone; the area is not below it
    expect(incomerDeviceIds(nodes, "t1")).toEqual(["d-inc1"]);
    // a retired plain meter is left out
    expect(incomerDeviceIds(nodes, "site", new Set(["d-p2"]))).toEqual(["d-inc1", "d-p1", "d-p3"]);
    // a metered sub-area contributes its own Total once, not its meters
    const metered = [...nodes, inc("subt", "sub", "d-subt")];
    expect(incomerDeviceIds(metered, "site")).toEqual(["d-inc1", "d-p1", "d-p2", "d-subt"]);
    // the same devices as the balance plan and the energy plan use for this node
    const bp = planBalance(
      nodes.map((x) => ({ ...x, name: x.id })),
      "site",
    );
    expect([...(bp?.incomer?.deviceIds ?? [])].sort()).toEqual(all);
  });
  it("an own Total is the whole node: plain meters beside it are not added", () => {
    const nodes = [
      node("site", null, "site"),
      inc("tot", "site", "d-tot"),
      node("p", "site", "meter", { deviceId: "d-p" }),
    ];
    expect(incomerDeviceIds(nodes, "site")).toEqual(["d-tot"]);
  });
});

describe("totalNodeIdsCovering (rules settled in the web review) and incomerDeviceIds agree", () => {
  const node = (
    id: string,
    parentId: string | null,
    kind: string,
    over: Partial<NodeLike> = {},
  ): NodeLike => ({ id, parentId, kind: kind as NodeLike["kind"], deviceId: null, isTotal: false, ...over });
  const tot = (id: string, parent: string, deviceId: string): NodeLike =>
    node(id, parent, "meter", { deviceId, isTotal: true });
  // site -> supply -> tx1 -> { i1 (total), f1 -> { t1 (total), m1 } }
  //                -> tx2 -> { i2 (total), f3 -> m3 }
  const multi: NodeLike[] = [
    node("s", null, "site"),
    node("sup", "s", "supply"),
    node("tx1", "sup", "transformer"),
    tot("i1", "tx1", "d-i1"),
    node("f1", "tx1", "feeder"),
    tot("t1", "f1", "d-t1"),
    node("m1", "f1", "meter", { deviceId: "d-m1" }),
    node("tx2", "sup", "transformer"),
    tot("i2", "tx2", "d-i2"),
    node("f3", "tx2", "feeder"),
    node("m3", "f3", "meter", { deviceId: "d-m3" }),
  ];

  it("a Total covers every descendant of its node, deeper Totals included; every ancestor counts", () => {
    expect(totalNodeIdsCovering(multi, "m1").sort()).toEqual(["i1", "t1"]);
    expect(totalNodeIdsCovering(multi, "t1")).toEqual(["i1"]);
    expect(totalNodeIdsCovering(multi, "f1")).toEqual(["i1"]);
  });
  it("different transformers never cover each other; sibling Totals do not cover each other", () => {
    expect(totalNodeIdsCovering(multi, "f3")).toEqual(["i2"]);
    expect(totalNodeIdsCovering(multi, "m3")).toEqual(["i2"]);
    expect(totalNodeIdsCovering(multi, "i1")).toEqual([]);
    expect(totalNodeIdsCovering(multi, "i2")).toEqual([]);
    expect(totalNodeIdsCovering(multi, "s")).toEqual([]);
  });
  it("two live sibling Totals are duplicates: the first live one counts, in both directions", () => {
    const three: NodeLike[] = [...multi, tot("ia", "tx2", "d-ia"), tot("ib", "tx2", "d-ib")];
    expect(totalNodeIdsCovering(three, "ia")).toEqual(["i2"]);
    expect(totalNodeIdsCovering(three, "ib")).toEqual(["i2", "ia"]);
    // the downward read takes the first live Total only, so duplicates are not summed
    expect(incomerDeviceIds(three, "tx2")).toEqual(["d-i2"]);
    expect(incomerDeviceIds(three, "s")).toEqual(["d-i1", "d-i2"]);
    // a retired first Total is not live: the next one becomes the reading, in both directions
    const retired = new Set(["d-i2"]);
    expect(totalNodeIdsCovering(three, "ib", retired)).toEqual(["ia"]);
    expect(incomerDeviceIds(three, "tx2", retired)).toEqual(["d-ia"]);
  });
  it("a retired Total covers nothing", () => {
    const retired = new Set(["d-i1"]);
    expect(totalNodeIdsCovering(multi, "m1", retired)).toEqual(["t1"]);
    expect(totalNodeIdsCovering(multi, "f3", retired)).toEqual(["i2"]);
    // the node falls back to what is below it: the feeder Total stands in for the retired incomer
    expect(incomerDeviceIds(multi, "s", retired)).toEqual(["d-i2", "d-t1"]);
  });
  it("no incomer returned for a node is covered by another incomer returned for it", () => {
    for (const n of multi) {
      if (n.kind === "meter") continue;
      const devs = incomerDeviceIds(multi, n.id);
      const nodeOf = (d: string) => multi.find((m) => m.deviceId === d)!.id;
      const ids = new Set(devs.map(nodeOf));
      for (const id of ids) {
        for (const c of totalNodeIdsCovering(multi, id)) expect(ids.has(c)).toBe(false);
      }
    }
  });
});

describe("a second live Total under one parent is a duplicate, never a contributor", () => {
  const tree = [
    n("site", null, "site"),
    n("t1", "site", "meter", "D1", true),
    n("t2", "site", "meter", "D2", true),
    n("m", "site", "meter", "D3"),
  ];
  const amounts: Record<string, number> = { D1: 100, D2: 100, D3: 40 };
  const of = (d: string) => (d in amounts ? { total: amounts[d]!, complete: true } : undefined);

  it("makeNodeLayout: the first live Total is the node, the duplicate is left out entirely", () => {
    const l = makeNodeLayout(tree)("site");
    expect(l.ownTotal?.id).toBe("t1");
    expect(l.flat.map((x) => x.id)).toEqual(["m"]);
    expect(l.parts.flatMap((p) => p.leaves.map((x) => x.id))).toEqual(["m"]);
  });
  it("makeNodeLayout: a retired first Total hands the role to the next live one", () => {
    const l = makeNodeLayout(tree, new Set(["D1"]))("site");
    expect(l.ownTotal?.id).toBe("t2");
    expect(l.flat.map((x) => x.id)).toEqual(["m"]);
  });
  it("makeNodeLayout: also below a supply/transformer node", () => {
    const nodes = [
      n("site", null, "site"),
      n("tx", "site", "transformer"),
      n("i1", "tx", "meter", "D1", true),
      n("i2", "tx", "meter", "D2", true),
      n("m", "tx", "meter", "D3"),
    ];
    const l = makeNodeLayout(nodes)("site");
    expect(l.parts).toHaveLength(1);
    expect(l.parts[0]!.inc?.id).toBe("i1");
    expect(l.flat.map((x) => x.id)).toEqual(["m"]);
  });
  it("planNodeEnergy: the unmetered part is not negative", () => {
    const e = planNodeEnergy(tree, of).get("site")!;
    expect(e).toMatchObject({ basis: "total_meter", total: 100, childrenTotal: 40, unmeteredTotal: 60 });
  });
  it("planBalance: the duplicate is neither a child nor a second incomer", () => {
    const b = planBalance(tree, "site")!;
    expect(b.incomer?.deviceIds).toEqual(["D1"]);
    expect(b.children.map((c) => c.nodeId)).toEqual(["m"]);
  });
});

describe("coverage at the 95% line (answer 18)", () => {
  const nodes = [n("s", null, "site"), n("m", "s", "meter", "D")];
  const lowOf = (coverage: number) =>
    planNodeEnergy(nodes, () => ({ total: 1, complete: true, coverage })).get("s")!.coverage.low ?? [];
  it("exactly 95% is not low; just under is", () => {
    expect(lowOf(0.95)).toEqual([]);
    expect(lowOf(0.9499)).toEqual(["m"]);
  });
});

describe("singleMainMeter (the site only; every other node is null)", () => {
  const main = (id: string, parent: string, device: string) =>
    n(id, parent, "meter", device, true);
  const plain = (id: string, parent: string, device: string) =>
    n(id, parent, "meter", device);
  // site -> supply -> transformer
  const top = [
    n("s", null, "site"),
    n("sup", "s", "supply"),
    n("tx", "sup", "transformer"),
  ];
  const inc = main("i", "tx", "M");
  const second = [n("tx2", "sup", "transformer"), main("i2", "tx2", "M2")];
  const M = { deviceId: "M" };

  it.each<[string, BalanceNode[], Record<string, unknown>, string[]?]>([
    ["below the transformer", [...top, inc], { s: M, sup: null, tx: null }],
    [
      "below a transformer below a transformer",
      [...top, n("tx9", "tx", "transformer"), main("i", "tx9", "M")],
      { s: M, tx: null, tx9: null },
    ],
    [
      "a feeder in between",
      [...top, n("f", "tx", "feeder"), main("i", "f", "M")],
      { s: null, sup: null, tx: null, f: null },
    ],
    [
      "an area's Total, a transformer without a meter beside it",
      [...top, n("a", "s", "area"), n("b", "a", "area"), main("i", "b", "M")],
      { s: null, tx: null, a: null, b: null },
    ],
    [
      "an area's Total two areas below the transformer",
      [...top, n("a", "tx", "area"), n("b", "a", "area"), main("i", "b", "M")],
      { s: null, sup: null, tx: null, b: null },
    ],
    [
      "an area's Total, an area without a meter beside it",
      [
        n("s", null, "site"),
        n("a", "s", "area"),
        main("i", "a", "M"),
        n("b", "s", "area"),
      ],
      { s: null, a: null },
    ],
    [
      "an area's Total beside the main meter",
      [
        ...top,
        inc,
        n("a", "tx", "area"),
        main("t", "a", "A"),
        n("x", "s", "area"),
        main("u", "x", "X"),
      ],
      { s: "part", tx: null },
    ],
    [
      "a plain meter beside the main meter",
      [...top, inc, plain("g", "s", "G")],
      { s: "part", tx: null },
    ],
    [
      "two main meters",
      [...top, inc, ...second],
      { s: "several", sup: null, tx: null },
    ],
    ["the other main meter off", [...top, inc, ...second], { s: "off", tx: null }, ["M2"]],
    ["the only main meter off", [...top, inc, plain("g", "tx", "G")], { s: "off", tx: null }, ["M"]],
    [
      "the main meter off and an area's Total working",
      [...top, inc, n("a", "s", "area"), main("t", "a", "A")],
      { s: "off", tx: null },
      ["M"],
    ],
    [
      "an area beside the main meter with its Total off",
      [...top, inc, n("a", "s", "area"), main("t", "a", "A")],
      { s: M, tx: null },
      ["A"],
    ],
    [
      "an old main meter used again as an area's Total, switched off later",
      [...top, inc, n("a", "s", "area"), n("b", "a", "area"), main("t", "b", "OLD")],
      { s: M, a: null },
      ["OLD"],
    ],
    [
      "a replaced main meter, old off and new on",
      [...top, main("old", "tx", "OLD"), inc],
      { s: M, sup: null, tx: null },
      ["OLD"],
    ],
    [
      "a replaced sub-total below the main meter",
      [
        ...top,
        inc,
        n("a", "tx", "area"),
        main("o", "a", "OLD"),
        main("t", "a", "NEW"),
      ],
      { s: M, tx: null },
      ["OLD"],
    ],
    [
      "a plain meter off elsewhere",
      [...top, inc, plain("g", "s", "G")],
      { s: M },
      ["G"],
    ],
  ])("%s", (_name, nodes, expected, off = []) => {
    const got = Object.fromEntries(
      Object.keys(expected).map((id) => [
        id,
        singleMainMeter(nodes, id, new Set(off)),
      ]),
    );
    expect(got).toEqual(expected);
  });
});

describe("SINGLE_MAIN_TAG_KEYS", () => {
  // a tag added here is read from one meter for the whole site: an owner decision, not a detail
  it("holds voltage and total power factor, nothing else", () => {
    expect(SINGLE_MAIN_TAG_KEYS).toEqual([
      "v_an",
      "v_bn",
      "v_cn",
      "v_ln_avg",
      "v_ab",
      "v_bc",
      "v_ca",
      "v_ll_avg",
      "pf_total",
    ]);
  });
});
