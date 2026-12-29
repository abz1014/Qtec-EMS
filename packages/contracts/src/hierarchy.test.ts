import { describe, expect, it } from "vitest";
import {
  ALLOWED_CHILD_KINDS,
  BREAKER_NAME_MAX,
  HIERARCHY_KINDS,
  HierarchyNodeInputSchema,
  isNonMeteredKind,
  layoutHierarchy,
  validateHierarchy,
  WINDINGS,
  type HierarchyNodeInput,
} from "./hierarchy";
import { planNodeEnergy } from "./nodeEnergy";

const base: HierarchyNodeInput[] = [
  { id: "site", parentId: null, kind: "site", name: "Site", deviceId: null, isTotal: false },
  { id: "inc", parentId: "site", kind: "meter", name: "Incomer", deviceId: "d1", isTotal: true },
  { id: "a1", parentId: "site", kind: "area", name: "Area", deviceId: null, isTotal: false },
  { id: "m2", parentId: "a1", kind: "meter", name: "M2", deviceId: "d2", isTotal: false },
];
const codes = (nodes: HierarchyNodeInput[]) =>
  validateHierarchy({ siteId: "s", nodes }).map((i) => i.code);

describe("supply and transformer kinds", () => {
  it("are known, non-metered; supply only under site, transformer only under supply, metered nodes under a transformer", () => {
    expect(HIERARCHY_KINDS).toContain("supply");
    expect(HIERARCHY_KINDS).toContain("transformer");
    expect(isNonMeteredKind("supply")).toBe(true);
    expect(isNonMeteredKind("meter")).toBe(false);
    expect(ALLOWED_CHILD_KINDS.supply).toEqual(["transformer"]);
    expect(ALLOWED_CHILD_KINDS.transformer).toEqual(["area", "feeder", "meter"]);
    expect(ALLOWED_CHILD_KINDS.site).toContain("supply");
    expect(ALLOWED_CHILD_KINDS.site).not.toContain("transformer");
  });
  it("validate a supply -> transformer chain with ratings", () => {
    const nodes: HierarchyNodeInput[] = [
      ...base,
      { id: "sup", parentId: "site", kind: "supply", name: "Utility", deviceId: null, isTotal: false, ratingKv: 11 },
      { id: "tr", parentId: "sup", kind: "transformer", name: "TX1", deviceId: null, isTotal: false, ratingKv: 0.4, ratingKva: 1000 },
    ];
    expect(codes(nodes)).toEqual([]);
  });
  it("validate the mockup layout site -> supply -> transformer -> incomer, areas", () => {
    const nodes: HierarchyNodeInput[] = [
      { id: "site", parentId: null, kind: "site", name: "Site", deviceId: null, isTotal: false },
      { id: "sup", parentId: "site", kind: "supply", name: "Utility 11 kV", deviceId: null, isTotal: false, ratingKv: 11 },
      { id: "tr", parentId: "sup", kind: "transformer", name: "TX", deviceId: null, isTotal: false, ratingKv: 0.4, ratingKva: 1000 },
      { id: "inc", parentId: "tr", kind: "meter", name: "Incomer", deviceId: "d1", isTotal: true },
      { id: "a1", parentId: "tr", kind: "area", name: "Area", deviceId: null, isTotal: false },
      { id: "m2", parentId: "a1", kind: "meter", name: "M2", deviceId: "d2", isTotal: false },
    ];
    expect(codes(nodes)).toEqual([]);
  });
  it("reject a transformer under the site or an area, and a supply under a supply or transformer", () => {
    const under = (kind: "transformer" | "supply", parentId: string, parentKind: "supply" | "transformer") => {
      const nodes: HierarchyNodeInput[] = [
        ...base,
        { id: "p", parentId: "site", kind: parentKind, name: "P", deviceId: null, isTotal: false },
        { id: "x", parentId, kind, name: "X", deviceId: null, isTotal: false },
      ];
      return codes(nodes);
    };
    expect(under("transformer", "site", "supply")).toContain("bad_nesting");
    expect(under("transformer", "a1", "supply")).toContain("bad_nesting");
    expect(under("supply", "p", "supply")).toContain("bad_nesting");
  });
  it("count a total meter against its direct parent: one incomer per transformer is fine", () => {
    const tx = (id: string, parentId: string): HierarchyNodeInput => ({
      id,
      parentId,
      kind: "transformer",
      name: id,
      deviceId: null,
      isTotal: false,
    });
    const inc = (id: string, parentId: string, deviceId: string): HierarchyNodeInput => ({
      id,
      parentId,
      kind: "meter",
      name: id,
      deviceId,
      isTotal: true,
    });
    const sup: HierarchyNodeInput = {
      id: "sup",
      parentId: "site",
      kind: "supply",
      name: "U",
      deviceId: null,
      isTotal: false,
    };
    // base already has a total directly under the site: the transformer incomer is a different parent
    expect(codes([...base, sup, tx("tr", "sup"), inc("inc2", "tr", "d9")])).not.toContain(
      "multiple_totals",
    );
    // two transformers under one supply, an incomer each
    expect(
      codes([
        ...base,
        sup,
        tx("t1", "sup"),
        inc("i1", "t1", "d8"),
        tx("t2", "sup"),
        inc("i2", "t2", "d9"),
      ]),
    ).not.toContain("multiple_totals");
    // two totals under the same transformer are still one too many
    expect(
      codes([...base, sup, tx("t1", "sup"), inc("i1", "t1", "d8"), inc("i2", "t1", "d9")]),
    ).toContain("multiple_totals");
  });
  it("reject a meter under a supply and a device on a supply", () => {
    const nodes: HierarchyNodeInput[] = [
      ...base,
      { id: "sup", parentId: "site", kind: "supply", name: "Utility", deviceId: null, isTotal: false },
      { id: "m9", parentId: "sup", kind: "meter", name: "M9", deviceId: "d9", isTotal: false },
    ];
    expect(codes(nodes)).toContain("bad_nesting");
    const bad = [
      ...base,
      { id: "sup", parentId: "site", kind: "supply" as const, name: "U", deviceId: "d7", isTotal: false },
    ];
    expect(codes(bad)).toContain("device_on_non_meter");
  });
  it("reject ratings on kinds that do not take them", () => {
    const kv = [...base, { id: "x", parentId: "site", kind: "feeder" as const, name: "F", deviceId: null, isTotal: false, ratingKv: 11 }];
    expect(codes(kv)).toContain("rating_not_allowed");
    const kva = [
      ...base,
      { id: "s", parentId: "site", kind: "supply" as const, name: "S", deviceId: null, isTotal: false, ratingKva: 500 },
    ];
    expect(codes(kva)).toContain("rating_not_allowed");
  });
  it("cannot be marked total", () => {
    const nodes = [...base, { id: "s", parentId: "site", kind: "supply" as const, name: "S", deviceId: null, isTotal: true }];
    expect(codes(nodes)).toContain("total_not_meter");
  });
});

describe("icon", () => {
  it("is optional, restricted to the icon set, and kept by layout", () => {
    expect(HierarchyNodeInputSchema.safeParse({ ...base[2], icon: "pump" }).success).toBe(true);
    expect(HierarchyNodeInputSchema.safeParse({ ...base[2], icon: "rocket" }).success).toBe(false);
    expect(HierarchyNodeInputSchema.safeParse(base[2]).success).toBe(true);
    const laid = layoutHierarchy([base[0]!, base[1]!, { ...base[2]!, icon: "fan" }]);
    expect(laid.find((n) => n.id === "a1")?.icon).toBe("fan");
    expect(laid.find((n) => n.id === "inc")).not.toHaveProperty("icon");
  });
  it("existing documents without the new fields still validate unchanged", () => {
    expect(codes(base)).toEqual([]);
  });
});

describe("energy plan ignores non-metered nodes", () => {
  it("never counts a supply or transformer as a child or as unmeasured", () => {
    const nodes = layoutHierarchy([
      ...base,
      { id: "sup", parentId: "site", kind: "supply", name: "U", deviceId: null, isTotal: false },
      { id: "tr", parentId: "sup", kind: "transformer", name: "T", deviceId: null, isTotal: false },
    ]);
    const plan = planNodeEnergy(nodes, (d) => ({ total: d === "d1" ? 100 : 40, complete: true }));
    const site = plan.get("site")!;
    expect(site.basis).toBe("total_meter");
    expect(site.total).toBe(100);
    expect(site.childrenTotal).toBe(40);
    expect(site.unmeteredTotal).toBe(60);
    expect(plan.get("site")!.complete).toBe(true);
  });
});

describe("breaker names and transformer windings", () => {
  const meter = base[3]!;
  const parse = (extra: Record<string, unknown>) =>
    HierarchyNodeInputSchema.safeParse({ ...meter, ...extra });
  const chain: HierarchyNodeInput[] = [
    ...base,
    { id: "sup", parentId: "site", kind: "supply", name: "Utility" },
    { id: "tr", parentId: "sup", kind: "transformer", name: "TX1" },
  ];
  const withNode = (id: string, extra: Partial<HierarchyNodeInput>) =>
    chain.map((n) => (n.id === id ? { ...n, ...extra } : n));

  it("limits a name to 1 to 16 characters after trimming", () => {
    expect(BREAKER_NAME_MAX).toBe(16);
    expect(parse({ breakerName: "  Q1  " }).data?.breakerName).toBe("Q1");
    expect(parse({ breakerName: "Q 1" }).data?.breakerName).toBe("Q 1");
    expect(parse({ breakerName: "x".repeat(16) }).success).toBe(true);
    expect(parse({ breakerName: ` ${"x".repeat(16)} ` }).success).toBe(true);
    for (const bad of ["", "   ", "x".repeat(17), "Q\u00001", "Q\t1", "Q\n1", "Q\u007f1", "Q\u00851", 5, null])
      expect(parse({ breakerName: bad }).success, JSON.stringify(bad)).toBe(false);
  });

  it("takes a name on every kind, a total meter included", () => {
    const named = chain.map((n) => ({ ...n, breakerName: "Q1" }));
    expect(codes(named)).toEqual([]);
    expect(layoutHierarchy(named).map((n) => n.breakerName)).toEqual(named.map(() => "Q1"));
  });

  it("takes delta or star on a transformer, each alone", () => {
    expect(WINDINGS).toEqual(["delta", "star"]);
    expect(parse({ primaryWinding: "wye" }).success).toBe(false);
    expect(parse({ secondaryWinding: "" }).success).toBe(false);
    expect(codes(withNode("tr", { primaryWinding: "delta" }))).toEqual([]);
    expect(codes(withNode("tr", { secondaryWinding: "star" }))).toEqual([]);
  });

  it.each(["site", "inc", "a1", "sup"])("refuses a winding on %s", (id) => {
    for (const field of ["primaryWinding", "secondaryWinding"] as const)
      expect(codes(withNode(id, { [field]: "star" }))).toEqual(["winding_not_allowed"]);
  });

  it("layout keeps the fields and adds none when not entered", () => {
    const laid = layoutHierarchy(
      withNode("tr", { breakerName: " Q1 ", primaryWinding: "delta", secondaryWinding: "star" }),
    );
    expect(laid.find((n) => n.id === "tr")).toMatchObject({
      breakerName: "Q1",
      primaryWinding: "delta",
      secondaryWinding: "star",
    });
    for (const key of ["breakerName", "primaryWinding", "secondaryWinding"])
      expect(laid.find((n) => n.id === "sup")).not.toHaveProperty(key);
  });
});
