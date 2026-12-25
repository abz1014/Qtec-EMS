import { describe, expect, it } from "vitest";
import {
  inPlaceGap,
  metersBefore,
  nodesAt,
  placeCuts,
  type PlaceLink,
} from "./placeSegments";
import { assignedByPlace } from "./utilityConnection";

const link = (
  oldDeviceId: string,
  newDeviceId: string,
  end: number,
  start: number,
  undone = false,
): PlaceLink => ({
  oldDeviceId,
  newDeviceId,
  oldEndAt: new Date(end),
  newStartAt: new Date(start),
  undoneAt: undone ? new Date(0) : null,
});
const chain = [link("a", "b", 100, 120), link("b", "c", 200, 200)];
const on = { enabled: true };
const meters = new Map([
  ["b", on],
  ["c", on],
  ["x", on],
]);
const nodes = [
  { kind: "meter", deviceId: "c" },
  { kind: "meter", deviceId: "x" },
  { kind: "area", deviceId: null },
];

describe("the places of a tree", () => {
  it("lists the changes, the earlier meters and the gaps; an undone link is not there", () => {
    expect(placeCuts([...chain, link("x", "y", 7, 9, true)])).toEqual([
      100, 120, 200,
    ]);
    expect(metersBefore("c", chain)).toEqual(["b", "a"]);
    expect(metersBefore("a", chain)).toEqual([]);
    expect(
      [99, 100, 119, 120, 200].map((t) => inPlaceGap("c", chain, t)),
    ).toEqual([false, true, true, false, false]);
  });

  it("puts the meter of the time at the node, and says when the place is empty", () => {
    const at = (from: number, to: number) => {
      const r = nodesAt(nodes, chain, meters, from, to);
      return [r.nodes[0]!.deviceId, r.standing, r.gaps, r.nodes[1]!.deviceId];
    };
    expect(at(0, 100)).toEqual(["a", ["a"], [], "x"]);
    expect(at(100, 120)).toEqual(["c", [], ["c"], "x"]);
    expect(at(120, 200)).toEqual(["b", ["b"], [], "x"]);
    expect(at(200, 300)).toEqual(["c", [], [], "x"]);
    expect(nodesAt(nodes, [], meters, 0, 100).nodes).toEqual(nodes);
  });

  it("passes an assignment to the other meters of the place, unless they have their own", () => {
    const run = (one: string[], two: string[]) =>
      assignedByPlace(
        [{ assignedDeviceIds: one }, { assignedDeviceIds: two }],
        chain,
      ).map((c) => [...c.assignedDeviceIds].sort());
    expect(run(["a"], [])).toEqual([["a", "b", "c"], []]);
    expect(run([], ["c"])).toEqual([[], ["a", "b", "c"]]);
    // the newest assigned meter passes it on; one assigned in its own name keeps it
    expect(run(["a"], ["c"])).toEqual([["a"], ["b", "c"]]);
    expect(run(["x"], [])).toEqual([["x"], []]);
  });
});
