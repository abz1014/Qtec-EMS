import { describe, expect, it } from "vitest";
import {
  BillDateSchema,
  connectionIncomerDeviceIds,
  ConnectionIncomersSchema,
  SanctionedLoadCreateSchema,
  sanctionedLoadOn,
  sanctionedLoadsInPeriod,
  siteIncomers,
  unassignedIncomerDeviceIds,
  utilityIncomersInWindow,
  type SanctionedLoad,
} from "./utilityConnection";

const conn = (id: string, ...assignedDeviceIds: string[]) => ({
  id,
  assignedDeviceIds,
});

describe("which incomers feed a bill", () => {
  it("one connection takes every utility incomer, assigned or not", () => {
    expect(
      connectionIncomerDeviceIds(["a", "b"], [conn("c1", "a")], "c1"),
    ).toEqual(["a", "b"]);
    expect(unassignedIncomerDeviceIds(["a", "b"], [conn("c1")])).toEqual([]);
  });

  it("two connections take only what is assigned, and report the rest", () => {
    const two = [conn("c1", "a", "gen"), conn("c2")];
    expect(connectionIncomerDeviceIds(["a", "b"], two, "c1")).toEqual(["a"]);
    expect(connectionIncomerDeviceIds(["a", "b"], two, "c2")).toEqual([]);
    expect(unassignedIncomerDeviceIds(["a", "b"], two)).toEqual(["b"]);
    expect(connectionIncomerDeviceIds(["a"], two, "nope")).toEqual([]);
  });
});

const node = (
  id: string,
  parentId: string | null,
  kind: "site" | "supply" | "meter",
  deviceId: string | null = null,
) => ({ id, parentId, kind, deviceId, isTotal: deviceId !== null });

describe("site incomers", () => {
  const nodes = [
    node("site", null, "site"),
    node("s1", "site", "supply"),
    node("m1", "s1", "meter", "grid"),
    node("s2", "site", "supply"),
    node("m2", "s2", "meter", "genset"),
    node("s3", "site", "supply"),
    node("m3", "s3", "meter", "pv"),
    node("s4", "site", "supply"),
    node("m4", "s4", "meter", "old"),
    node("s5", "site", "supply"),
    node("m5", "s5", "meter", "lost"),
  ];
  const types = new Map([
    ["s2", "generator"],
    ["s3", "solar"],
  ] as const);

  it("carries the supply type, keeps a dated retired meter and drops an undated one", () => {
    const list = siteIncomers(nodes, types, [
      { deviceId: "old", retiredAt: "2026-11-01T00:00:00.000Z" },
      { deviceId: "lost", retiredAt: null },
    ]);
    expect(list).toEqual([
      { deviceId: "genset", supplyType: "generator", retiredAt: null },
      { deviceId: "grid", supplyType: "utility", retiredAt: null },
      {
        deviceId: "old",
        supplyType: "utility",
        retiredAt: "2026-11-01T00:00:00.000Z",
      },
      { deviceId: "pv", supplyType: "solar", retiredAt: null },
    ]);
  });

  it("is empty without a site node", () => {
    expect(siteIncomers([], new Map(), [])).toEqual([]);
  });
});

describe("a replaced main meter", () => {
  const retired = (...ids: string[]) =>
    ids.map((deviceId) => ({ deviceId, retiredAt: "2026-11-01T00:00:00Z" }));
  const listed = (meters: string[], gone: string[]) =>
    siteIncomers(
      [
        node("site", null, "site"),
        node("s1", "site", "supply"),
        ...meters.map((d, i) => node(`m${i}`, "s1", "meter", d)),
      ],
      new Map(),
      retired(...gone),
    ).map((i) => i.deviceId);

  it("lists the old and the new one, whichever comes first", () => {
    expect(listed(["old", "new"], ["old"])).toEqual(["new", "old"]);
    expect(listed(["new", "old"], ["old"])).toEqual(["new", "old"]);
  });

  it("lists two retired main meters and the live one", () => {
    expect(listed(["a", "b", "live"], ["a", "b"])).toEqual(["a", "b", "live"]);
    expect(listed(["live", "a", "b"], ["a", "b"])).toEqual(["a", "b", "live"]);
  });

  it("counts only what is not gone in the window", () => {
    const nodes = [
      node("site", null, "site"),
      node("s1", "site", "supply"),
      node("m0", "s1", "meter", "old"),
      node("m1", "s1", "meter", "new"),
    ];
    expect(utilityIncomersInWindow(nodes, new Map(), new Set(["old"]))).toEqual(
      ["new"],
    );
    expect(
      utilityIncomersInWindow(nodes, new Map([["s1", "solar"]]), new Set()),
    ).toEqual([]);
  });
});

describe("sanctioned load by date", () => {
  const loads: SanctionedLoad[] = [
    { id: "c", startDate: "2026-07-20", kw: 1500 },
    { id: "a", startDate: null, kw: 1100 },
    { id: "b", startDate: "2026-07-01", kw: 1200 },
  ];

  it("takes the value that started last", () => {
    expect(sanctionedLoadOn(loads, "2026-06-30")?.kw).toBe(1100);
    expect(sanctionedLoadOn(loads, "2026-07-01")?.kw).toBe(1200);
    expect(sanctionedLoadOn(loads, "2027-01-01")?.kw).toBe(1500);
    expect(
      sanctionedLoadOn(
        [{ id: "x", startDate: "2026-07-01", kw: 1 }],
        "2026-06-30",
      ),
    ).toBeNull();
  });

  it("lists every value in force inside a bill, without splitting anything", () => {
    const kws = (from: string, to: string) =>
      sanctionedLoadsInPeriod(loads, from, to).map((l) => l.kw);
    expect(kws("2026-07-05", "2026-08-05")).toEqual([1200, 1500]);
    expect(kws("2026-06-05", "2026-07-01")).toEqual([1100]);
    expect(kws("2026-08-05", "2026-09-05")).toEqual([1500]);
  });
});

describe("request shapes", () => {
  it("refuses a date that does not exist, a load of 0 and a meter listed twice", () => {
    expect(BillDateSchema.safeParse({ date: "2026-02-30" }).success).toBe(
      false,
    );
    expect(BillDateSchema.safeParse({ date: "2026-02-28" }).success).toBe(true);
    expect(
      SanctionedLoadCreateSchema.safeParse({ startDate: null, kw: 0 }).success,
    ).toBe(false);
    expect(
      ConnectionIncomersSchema.safeParse({ revision: 1, deviceIds: ["a", "a"] })
        .success,
    ).toBe(false);
  });
});
