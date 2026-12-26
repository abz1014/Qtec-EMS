import { describe, expect, it } from "vitest";
import { utilityIncomerDeviceIds } from "./demand";
import { missingIncomer, stoppedIncomerNotes } from "./incomerMissing";

type N = Parameters<typeof utilityIncomerDeviceIds>[0][number];
const node = (
  id: string,
  parentId: string | null,
  kind: N["kind"],
  isTotal = false,
  supplyType?: N["supplyType"],
): N => ({
  id,
  parentId,
  kind,
  name: id.toUpperCase(),
  deviceId: kind === "meter" ? id : null,
  isTotal,
  ...(supplyType ? { supplyType } : {}),
});
const out = (...ids: string[]) => new Set(ids);

/** site, main (Total), two feeders beside it */
const beside = [
  node("root", null, "site"),
  node("main", "root", "meter", true),
  node("f1", "root", "meter"),
  node("f2", "root", "meter"),
];
/** site, two transformers with an incomer each, each with a feeder node that has its own Total */
const two = [
  node("root", null, "site"),
  node("sup", "root", "supply"),
  node("t1", "sup", "transformer"),
  node("m1", "t1", "meter", true),
  node("a1", "t1", "feeder"),
  node("f1", "a1", "meter", true),
  node("t2", "sup", "transformer"),
  node("m2", "t2", "meter", true),
  node("a2", "t2", "feeder"),
  node("f2", "a2", "meter", true),
];
/** three levels: site, area with a panel incomer, a sub-area below it with its own Total and a plain meter */
const three = [
  node("root", null, "site"),
  node("area", "root", "area"),
  node("panel", "area", "meter", true),
  node("sub", "area", "area"),
  node("subtot", "sub", "meter", true),
  node("load", "sub", "meter"),
];

describe("missingIncomer", () => {
  it("nothing out: none", () => {
    for (const tree of [beside, two, three]) expect(missingIncomer(tree, null, out())).toBeNull();
  });
  it("a Total out of service and no other in its place", () => {
    expect(missingIncomer(beside, null, out("main"))?.id).toBe("main");
    const withNew = [...beside, node("newm", "root", "meter")];
    expect(missingIncomer(withNew, null, out("main"))?.id).toBe("main");
  });
  it("a second Total in service at the same node: none", () => {
    const swapped = [...beside, node("newm", "root", "meter", true)];
    expect(missingIncomer(swapped, null, out("main"))).toBeNull();
  });
  it("two incomers, one missing", () => {
    expect(missingIncomer(two, null, out("m2"))?.id).toBe("m2");
    expect(missingIncomer(two, "t1", out("m2"))).toBeNull();
    expect(missingIncomer(two, "t2", out("m2"))?.id).toBe("m2");
  });
  it("a retired feeder under a live incomer is not one", () => {
    expect(missingIncomer(two, null, out("f1", "f2"))).toBeNull();
    expect(missingIncomer(beside, null, out("f1"))).toBeNull();
  });
  it("three levels: what is below a live Total does not count", () => {
    expect(missingIncomer(three, null, out("subtot"))).toBeNull();
    expect(missingIncomer(three, null, out("panel"))?.id).toBe("panel");
    expect(missingIncomer(three, "sub", out("panel"))).toBeNull();
    expect(missingIncomer(three, "sub", out("subtot"))?.id).toBe("subtot");
  });
});

describe("utilityIncomerDeviceIds with an incomer out of service", () => {
  it("sums nothing below that node, and keeps the other incomer apart", () => {
    const r = utilityIncomerDeviceIds(two, out("m2"));
    expect(r.utility).toEqual(["m1"]);
    expect(r.unmetered).toEqual([{ nodeId: "t2", name: "T2" }]);
  });
  it("with nothing running below, the retired incomer is not waited for (answer 59)", () => {
    const bare = two.filter((n) => n.id !== "a2" && n.id !== "f2");
    for (const gone of [out("m2"), out("m2", "f2")]) {
      const tree = gone.has("f2") ? two : bare;
      const r = utilityIncomerDeviceIds(tree, gone);
      expect(r.utility).toEqual(["m1"]);
      expect(r.unmetered).toEqual([]);
      expect(missingIncomer(tree, null, gone)).toBeNull();
    }
  });
  it("still lists a generator below the node as excluded", () => {
    const gen = [
      ...beside,
      node("gen", "root", "supply", false, "generator"),
      node("g", "gen", "meter", true),
    ];
    const r = utilityIncomerDeviceIds(gen, out("main"));
    expect(r.utility).toEqual([]);
    expect(r.excluded).toEqual([{ deviceId: "g", supplyType: "generator" }]);
  });
  it("a retired feeder under a live incomer changes nothing", () => {
    expect(utilityIncomerDeviceIds(two, out("f1", "f2"))).toEqual(utilityIncomerDeviceIds(two));
  });
});

describe("stoppedIncomerNotes", () => {
  const at = "2026-11-09T21:00:00.000Z"; // 02:00 on 10 November in Karachi
  const window = {
    from: Date.parse("2026-11-09T19:00:00Z"),
    to: Date.parse("2026-11-10T19:00:00Z"),
  };
  const notes = (
    devices: { id: string; enabled: boolean; retiredAt: string | null }[],
    links: { oldDeviceId: string; undoneAt?: string | null }[] = [],
    among?: Set<string>,
  ) => stoppedIncomerNotes(beside, devices, links, window.from, window.to, "Asia/Karachi", among);
  const retired = { id: "main", enabled: false, retiredAt: at };
  const text = "MAIN was retired on 10 Nov 02:00; nothing is counted for it after that.";

  it("says when a total stops inside the window", () => {
    expect(notes([retired])).toEqual([text]);
    expect(notes([retired], [], new Set(["main"]))).toEqual([text]);
  });
  it("says nothing otherwise", () => {
    expect(notes([{ id: "main", enabled: true, retiredAt: null }])).toEqual([]);
    expect(notes([{ id: "main", enabled: false, retiredAt: null }])).toEqual([]);
    for (const t of [window.from, window.to])
      expect(notes([{ ...retired, retiredAt: new Date(t).toISOString() }])).toEqual([]);
    expect(notes([retired], [{ oldDeviceId: "main" }])).toEqual([]);
    expect(notes([retired], [], new Set(["f1"]))).toEqual([]);
    expect(notes([{ ...retired, id: "f1" }])).toEqual([]);
  });
  it("a feeder with its own Total, under an incomer, is not an incomer", () => {
    const retiredIn = (id: string) =>
      stoppedIncomerNotes(
        two,
        [{ id, enabled: false, retiredAt: at }],
        [],
        window.from,
        window.to,
        "Asia/Karachi",
      );
    expect(retiredIn("f1")).toEqual([]);
    expect(retiredIn("f2")).toEqual([]);
    expect(retiredIn("m2")).toEqual([
      "M2 was retired on 10 Nov 02:00; nothing is counted for it after that.",
    ]);
  });
  it("an undone link is no successor", () => {
    expect(notes([retired], [{ oldDeviceId: "main", undoneAt: at }])).toEqual([text]);
  });
});
