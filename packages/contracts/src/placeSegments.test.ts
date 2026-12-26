import { describe, expect, it } from "vitest";
import { placeSegments, type PlaceLink } from "./placeSegments";
import type { RetirementLike } from "./retirement";

/** Times are minutes of one day, so the cases read like a timeline. */
const at = (min: number): Date =>
  new Date(Date.UTC(2027, 2, 12) + min * 60_000);
const min = (d: Date): number => (d.getTime() - at(0).getTime()) / 60_000;

const link = (
  oldDeviceId: string,
  newDeviceId: string,
  end: number,
  start: number,
  undone = false,
): PlaceLink => ({
  oldDeviceId,
  newDeviceId,
  oldEndAt: at(end),
  newStartAt: at(start),
  undoneAt: undone ? at(0) : null,
});

const on = (): RetirementLike => ({ enabled: true, retiredAt: null });
const off = (m: number | null): RetirementLike => ({
  enabled: false,
  retiredAt: m === null ? null : at(m).toISOString(),
});
const meters = (o: Record<string, RetirementLike>) =>
  new Map(Object.entries(o));

const run = (
  id: string,
  links: PlaceLink[],
  retirement: Map<string, RetirementLike>,
  from: number,
  to: number,
) =>
  placeSegments(id, links, retirement, at(from), at(to)).map(
    (s) => [s.deviceId, min(s.from), min(s.to)] as const,
  );

describe("placeSegments without a link", () => {
  const all = meters({ live: on(), gone: off(30), unknownDate: off(null) });
  it("gives the whole period, cuts at a retirement date, and drops a retired meter with no date", () => {
    expect(run("live", [], all, 0, 60)).toEqual([["live", 0, 60]]);
    expect(run("gone", [], all, 0, 60)).toEqual([["gone", 0, 30]]);
    expect(run("gone", [], all, 30, 60)).toEqual([]);
    expect(run("unknownDate", [], all, 0, 60)).toEqual([]);
  });
  it("gives nothing for an unknown device or an empty period", () => {
    expect(run("nobody", [], all, 0, 60)).toEqual([]);
    expect(run("live", [], all, 60, 60)).toEqual([]);
    expect(run("live", [], all, 60, 0)).toEqual([]);
  });
});

describe("placeSegments with links", () => {
  // the incomer A is retired at 630, B takes over at 650
  const links = [link("A", "B", 630, 650)];
  const state = meters({ A: off(630), B: on() });

  it("the current meter means the place: old part, gap, new part", () => {
    expect(run("B", links, state, 600, 720)).toEqual([
      ["A", 600, 630],
      ["B", 650, 720],
    ]);
  });
  it("the old meter means only the old meter", () => {
    expect(run("A", links, state, 600, 720)).toEqual([["A", 600, 630]]);
  });
  it("touching times leave no gap and no overlap", () => {
    expect(run("B", [link("A", "B", 630, 630)], state, 600, 720)).toEqual([
      ["A", 600, 630],
      ["B", 630, 720],
    ]);
  });
  it("a period fully before, after, or inside one part", () => {
    expect(run("B", links, state, 0, 600)).toEqual([["A", 0, 600]]);
    expect(run("B", links, state, 700, 800)).toEqual([["B", 700, 800]]);
    expect(run("B", links, state, 610, 620)).toEqual([["A", 610, 620]]);
    expect(run("B", links, state, 632, 648)).toEqual([]);
    expect(run("B", links, state, 630, 650)).toEqual([]);
    expect(run("A", links, state, 700, 800)).toEqual([]);
  });
  it("a chain of three runs in time order; a middle meter alone is only its own time", () => {
    const chain = [link("B", "C", 800, 830), link("A", "B", 630, 650)];
    const s = meters({ A: off(630), B: off(800), C: on() });
    expect(run("C", chain, s, 0, 900)).toEqual([
      ["A", 0, 630],
      ["B", 650, 800],
      ["C", 830, 900],
    ]);
    expect(run("B", chain, s, 0, 900)).toEqual([["B", 650, 800]]);
    expect(run("A", chain, s, 0, 900)).toEqual([["A", 0, 630]]);
  });
  it("an undone link is not there", () => {
    const undone = [link("A", "B", 630, 650, true)];
    expect(run("B", undone, state, 600, 720)).toEqual([["B", 600, 720]]);
    expect(run("A", undone, state, 600, 720)).toEqual([["A", 600, 630]]);
  });
  it("an old meter switched on again is still ended by the link", () => {
    const s = meters({ A: on(), B: on() });
    expect(run("A", links, s, 600, 720)).toEqual([["A", 600, 630]]);
    expect(run("B", links, s, 600, 720)).toEqual([
      ["A", 600, 630],
      ["B", 650, 720],
    ]);
  });
  it("the link's end rules, not a different retirement date of the old meter", () => {
    for (const retired of [off(600), off(700), off(null)]) {
      const s = meters({ A: retired, B: on() });
      expect(run("B", links, s, 0, 720)).toEqual([
        ["A", 0, 630],
        ["B", 650, 720],
      ]);
    }
  });
  it("the current meter's own retirement still ends the place", () => {
    expect(run("B", links, meters({ B: off(700) }), 0, 720)).toEqual([
      ["A", 0, 630],
      ["B", 650, 700],
    ]);
    // retired with no date: the new meter is never counted, the old part stays
    expect(run("B", links, meters({ B: off(null) }), 0, 720)).toEqual([
      ["A", 0, 630],
    ]);
  });
  it("takes ISO strings as well as dates", () => {
    const text: PlaceLink[] = [
      {
        oldDeviceId: "A",
        newDeviceId: "B",
        oldEndAt: at(630).toISOString(),
        newStartAt: at(650).toISOString(),
      },
    ];
    expect(run("B", text, state, 600, 720)).toHaveLength(2);
  });
  it("ends on bad data (a loop, or a link ending before its meter started) without overlapping", () => {
    const loop = [link("A", "B", 100, 110), link("B", "A", 200, 210)];
    expect(run("A", loop, state, 0, 300).length).toBeLessThanOrEqual(1);
    const backwards = [link("A", "B", 100, 100), link("B", "C", 50, 50)];
    const s = meters({ C: on() });
    expect(run("C", backwards, s, 0, 200)).toEqual([
      ["A", 0, 100],
      ["C", 100, 200],
    ]);
  });
});

describe("placeSegments, random chains", () => {
  let seed = 20261226;
  const rand = (n: number): number => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };

  it("never overlaps, never leaves the period, and parts plus gaps make the period", () => {
    for (let round = 0; round < 500; round++) {
      const count = 1 + rand(5);
      const links: PlaceLink[] = [];
      /** [start, end) of each meter at the place; -Infinity / Infinity = open. */
      const spans: [number, number][] = [];
      let start = -Infinity;
      let clock = rand(60);
      for (let i = 0; i < count - 1; i++) {
        const end = clock + rand(60);
        const next = end + (rand(3) === 0 ? 0 : rand(30));
        links.push(link(`m${i}`, `m${i + 1}`, end, next));
        spans.push([start, end]);
        start = next;
        clock = next;
      }
      const retired = rand(3) === 0 ? clock + rand(60) : null;
      spans.push([start, retired ?? Infinity]);
      const last = `m${count - 1}`;
      const state = meters({ [last]: retired === null ? on() : off(retired) });
      const from = rand(200) - 20;
      const to = from + rand(200);

      const parts = run(last, [...links].reverse(), state, from, to);

      let previous = from;
      let covered = 0;
      let gaps = 0;
      for (const [, a, b] of parts) {
        expect(a).toBeGreaterThanOrEqual(previous);
        expect(b).toBeGreaterThan(a);
        expect(b).toBeLessThanOrEqual(to);
        gaps += a - previous;
        covered += b - a;
        previous = b;
      }
      gaps += to - previous;
      expect(covered + gaps).toBe(to - from);
      // the same answer, minute by minute, from the spans themselves
      for (let m = from; m < to; m++) {
        const want = spans.findIndex(([a, b]) => m >= a && m < b);
        const got = parts.find(([, a, b]) => m >= a && m < b)?.[0];
        expect(got).toBe(want < 0 ? undefined : `m${want}`);
      }
    }
  });
});
