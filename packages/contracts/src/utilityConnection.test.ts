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
  incomersInWindow,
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
  supplyType?: "generator" | "solar",
) => ({
  id,
  name: id,
  parentId,
  kind,
  deviceId,
  isTotal: deviceId !== null,
  ...(supplyType ? { supplyType } : {}),
});

const live = (id: string) => ({ id, enabled: true, retiredAt: null });
const retired = (id: string, retiredAt: string | null) => ({
  id,
  enabled: false,
  retiredAt,
});
const nov1 = "2026-11-01T00:00:00.000Z";

describe("site incomers", () => {
  const nodes = [
    node("site", null, "site"),
    node("s1", "site", "supply"),
    node("m1", "s1", "meter", "grid"),
    node("s2", "site", "supply", null, "generator"),
    node("m2", "s2", "meter", "genset"),
    node("s3", "site", "supply", null, "solar"),
    node("m3", "s3", "meter", "pv"),
    node("s4", "site", "supply"),
    node("m4", "s4", "meter", "old"),
    node("s5", "site", "supply"),
    node("m5", "s5", "meter", "lost"),
  ];

  it("carries the supply type, keeps a dated retired meter and drops an undated one", () => {
    const list = siteIncomers(nodes, [
      live("grid"),
      live("genset"),
      live("pv"),
      retired("old", nov1),
      retired("lost", null),
    ]);
    expect(list).toEqual([
      { deviceId: "genset", supplyType: "generator", retiredAt: null },
      { deviceId: "grid", supplyType: "utility", retiredAt: null },
      { deviceId: "old", supplyType: "utility", retiredAt: nov1 },
      { deviceId: "pv", supplyType: "solar", retiredAt: null },
    ]);
  });

  it("is empty without a site node", () => {
    expect(siteIncomers([], [])).toEqual([]);
  });
});

describe("a replaced main meter", () => {
  const tree = (...meters: string[]) => [
    node("site", null, "site"),
    node("s1", "site", "supply"),
    ...meters.map((d, i) => node(`m${i}`, "s1", "meter", d)),
  ];
  const ids = (meters: string[], devices: Parameters<typeof siteIncomers>[1]) =>
    siteIncomers(tree(...meters), devices).map((i) => i.deviceId);
  const day = (d: string) => Date.parse(`${d}T00:00:00Z`);
  const counted = (meters: string[], from: string, to: string) =>
    incomersInWindow(
      tree(...meters),
      [retired("old", nov1), live("new")],
      day(from),
      day(to),
    ).utility;

  it("lists the old and the new one, whichever comes first", () => {
    const devices = [retired("old", nov1), live("new")];
    expect(ids(["old", "new"], devices)).toEqual(["new", "old"]);
    expect(ids(["new", "old"], devices)).toEqual(["new", "old"]);
  });

  it("lists two retired main meters and the live one", () => {
    const devices = [
      retired("a", nov1),
      retired("b", "2026-12-01T00:00:00.000Z"),
      live("live"),
    ];
    expect(ids(["a", "b", "live"], devices)).toEqual(["a", "b", "live"]);
    expect(ids(["live", "b", "a"], devices)).toEqual(["a", "b", "live"]);
  });

  it("lists both meters of a bill in which one took over, and one otherwise", () => {
    for (const meters of [
      ["old", "new"],
      ["new", "old"],
    ]) {
      expect(counted(meters, "2026-10-01", "2026-11-01")).toEqual(["old"]);
      expect(counted(meters, "2026-10-15", "2026-11-15")).toEqual([
        "new",
        "old",
      ]);
      expect(counted(meters, "2026-11-01", "2026-12-01")).toEqual(["new"]);
    }
  });

  it("names a place with meters but no Total meter instead of using them", () => {
    const nodes = [
      node("site", null, "site"),
      node("s1", "site", "supply"),
      { ...node("m0", "s1", "meter", "feeder"), isTotal: false },
    ];
    expect(incomersInWindow(nodes, [live("feeder")], 0, 1)).toEqual({
      utility: [],
      unmetered: ["s1"],
    });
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
      SanctionedLoadCreateSchema.safeParse({
        revision: 1,
        startDate: null,
        kw: 0,
      }).success,
    ).toBe(false);
    expect(
      ConnectionIncomersSchema.safeParse({ revision: 1, deviceIds: ["a", "a"] })
        .success,
    ).toBe(false);
  });
});
