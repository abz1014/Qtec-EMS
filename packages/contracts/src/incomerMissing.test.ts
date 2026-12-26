import { describe, expect, it } from "vitest";
import { utilityIncomerDeviceIds } from "./demand";
import {
  incomerLostFrom,
  lostIncomers,
  missingIncomer,
  noMoneyNote,
  stoppedIncomerNotes,
  INCOMER_MISSING_FIX,
  fromFeedersNote,
  isFromFeedersNote,
  isNoMoneyNote,
  missingIncomers,
  incomersLostFrom,
  successorsAsTotals,
  notesOfScope,
  notesOfTotal,
} from "./incomerMissing";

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

describe("incomerLostFrom", () => {
  const [from, at, to] = [0, 3_600_000, 7_200_000];
  const lost = (retiredAt: number | null, tree = beside, id: string | null = null) =>
    incomerLostFrom(
      tree,
      [{ id: "main", enabled: false, retiredAt: retiredAt === null ? null : new Date(retiredAt) }],
      id,
      from,
      to,
    );
  it("from the retirement date; the whole period without one or with an earlier one", () => {
    expect(lost(at)).toMatchObject({ atMs: at, node: { id: "main" } });
    expect(lost(null)?.atMs).toBe(from);
    expect(lost(from - 1)?.atMs).toBe(from);
  });
  it("never when the date is after the period, or the node is not measured by it", () => {
    expect(lost(to)).toBeNull();
    expect(lost(at, beside, "f1")).toBeNull();
    expect(incomerLostFrom(beside, [], null, from, to)).toBeNull();
  });
});

describe("notes for a missing incomer", () => {
  it("lists the nodes under the selection, and none where the incomer is running", () => {
    const out = new Set(["main"]);
    expect(lostIncomers(beside, null, out).map((n) => n.id)).toEqual(["root"]);
    expect(lostIncomers(beside, "f1", out)).toEqual([]);
    expect(lostIncomers(beside, null, new Set())).toEqual([]);
  });
  it("names the date only when it is inside the period", () => {
    expect(noMoneyNote("Site", null, "Asia/Karachi")).toBe(
      "Site: incomer missing, so no cost or maximum demand is given. " + INCOMER_MISSING_FIX,
    );
    expect(noMoneyNote("Site", Date.parse("2026-11-09T21:00:00Z"), "Asia/Karachi")).toBe(
      "Site: incomer missing from 10 Nov 02:00, so no cost or maximum demand is given from then on. " +
        INCOMER_MISSING_FIX,
    );
  });
});

describe("every missing area, not only the first (F-11)", () => {
  /** two areas, each with its own incomer and a feeder */
  const areas = [
    node("root", null, "site"),
    node("one", "root", "area"),
    node("p", "one", "meter", true),
    node("a", "one", "meter"),
    node("two", "root", "area"),
    node("c", "two", "meter", true),
    node("b", "two", "meter"),
  ];
  it("names both, the earliest first, each with its own date", () => {
    expect(missingIncomers(areas, null, out("p", "c")).map((n) => n.id)).toEqual(["p", "c"]);
    expect(missingIncomers(areas, "two", out("p", "c")).map((n) => n.id)).toEqual(["c"]);
    const lost = incomersLostFrom(
      areas,
      [
        { id: "p", retiredAt: new Date(2000).toISOString(), enabled: false },
        { id: "c", retiredAt: new Date(1000).toISOString(), enabled: false },
      ],
      null,
      0,
      3000,
    );
    expect(lost.map((l) => [l.node.id, l.atMs])).toEqual([
      ["c", 1000],
      ["p", 2000],
    ]);
  });
  it("says what clears the note, and each note is told apart", () => {
    const feeders = fromFeedersNote("one");
    const money = noMoneyNote("one", null, "Asia/Karachi", "maximum demand");
    expect(feeders).toBe("one: from feeders, incomer missing. " + INCOMER_MISSING_FIX);
    expect([isFromFeedersNote(feeders), isNoMoneyNote(feeders)]).toEqual([true, false]);
    expect([isFromFeedersNote(money), isNoMoneyNote(money)]).toEqual([false, true]);
    expect(isNoMoneyNote(noMoneyNote("one", 1000, "Asia/Karachi"))).toBe(true);
  });
  it("an area's Total below a live one stops there when meters below the area still run", () => {
    const at = "2026-11-09T21:00:00.000Z";
    const notes = stoppedIncomerNotes(
      three,
      [{ id: "subtot", enabled: false, retiredAt: at }],
      [],
      Date.parse("2026-11-09T19:00:00Z"),
      Date.parse("2026-11-10T19:00:00Z"),
      "Asia/Karachi",
    );
    expect(notes).toEqual([
      "SUBTOT was retired on 10 Nov 02:00; nothing is counted for it after that.",
    ]);
  });
});

describe("successorsAsTotals", () => {
  const meter = (id: string, parentId: string, isTotal = false) => ({
    id,
    parentId,
    kind: "meter",
    name: id,
    deviceId: id,
    isTotal,
  });
  const nodes = [meter("old", "one", true), meter("new", "one"), meter("far", "two")];
  const off = new Set(["old"]);
  const totals = (
    links: { oldDeviceId: string; newDeviceId: string; undoneAt?: unknown }[],
    out = off,
  ) =>
    successorsAsTotals(nodes, links, out)
      .filter((n) => n.isTotal)
      .map((n) => n.id);

  it("gives the Total to the successor beside the old node, also over a chain", () => {
    expect(totals([{ oldDeviceId: "old", newDeviceId: "new" }])).toEqual(["new"]);
    expect(
      totals([
        { oldDeviceId: "old", newDeviceId: "mid" },
        { oldDeviceId: "mid", newDeviceId: "new" },
      ]),
    ).toEqual(["new"]);
  });

  it("changes nothing for an undone link, a successor elsewhere, or an old meter that is on", () => {
    expect(totals([{ oldDeviceId: "old", newDeviceId: "new", undoneAt: "x" }])).toEqual(["old"]);
    expect(totals([{ oldDeviceId: "old", newDeviceId: "far" }])).toEqual(["old"]);
    expect(totals([{ oldDeviceId: "old", newDeviceId: "new" }], new Set())).toEqual(["old"]);
  });
});

describe("notesOfScope", () => {
  const nodes = [
    node("s", null, "site"),
    node("main", "s", "meter", true),
    node("a", "s", "area"),
    node("f", "a", "meter"),
  ];
  const stops = "MAIN was retired on 10 Nov 07:00; nothing is counted for it after that.";

  it("keeps the line for the site and for the lost meter, drops it for an area below", () => {
    expect(notesOfScope([stops, "x"], nodes, [])).toEqual([stops, "x"]);
    expect(notesOfScope([stops], nodes, ["main"])).toEqual([stops]);
    expect(notesOfScope([stops], nodes, ["s"])).toEqual([stops]);
    expect(notesOfScope([stops, "x"], nodes, ["a"])).toEqual(["x"]);
  });
});

describe("notesOfTotal", () => {
  const nodes = [
    node("s", null, "site"),
    node("main", "s", "meter", true),
    node("a", "s", "area"),
    node("f", "a", "meter", true),
    node("g", "a", "meter"),
  ];
  const line = (name: string) =>
    `${name} was retired on 10 Nov 07:00; nothing is counted for it after that.`;

  it("leaves out an area's meter while the site total is the main meter", () => {
    expect(notesOfTotal([line("F"), "x"], nodes, [], new Set(["f"]))).toEqual(["x"]);
    expect(notesOfTotal([line("F")], nodes, ["a"], new Set(["f"]))).toEqual([line("F")]);
  });

  it("both retired inside the period: nothing is out, the site total is the main meter", () => {
    expect(notesOfTotal([line("MAIN"), line("F")], nodes, [], new Set())).toEqual([line("MAIN")]);
  });

  it("main meter out for the whole period: the total used the area's meter", () => {
    expect(notesOfTotal([line("F")], nodes, [], new Set(["main"]))).toEqual([line("F")]);
    expect(notesOfTotal([line("MAIN")], nodes, ["a"], new Set(["main"]))).toEqual([]);
  });
});
