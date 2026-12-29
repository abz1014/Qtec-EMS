import { describe, expect, it } from 'vitest';
import {
  areaName,
  clip,
  FONT,
  itemBoxes,
  layoutOneLine,
  M,
  nameLines,
  nameWidth,
  overlappingLeaves,
  plateSizeFor,
  plateTopOf,
  type Box,
  type OneLineModel,
} from './layout';
import { flat, tree, twoBranch } from './testTree';

const leaves = (m: ReturnType<typeof layoutOneLine>) => m.items.filter((i) => i.kind === 'leaf');

describe('layoutOneLine', () => {
  it('is empty for a hierarchy with only the site', () => {
    expect(layoutOneLine(tree([{ id: 'site', parent: null, kind: 'site' }])).empty).toBe(true);
    expect(
      layoutOneLine({ siteId: 's', revision: 0, nodes: [], unassigned: [], retired: [] }).empty,
    ).toBe(true);
  });

  it('lays out one transformer: utility above it, incomer, bus and one drop per leaf', () => {
    const m = layoutOneLine(twoBranch(1, 3));
    expect(m.branches).toHaveLength(1);
    const b = m.branches[0]!;
    expect(b.supply?.name).toBe('Utility 11 kV');
    expect(b.transformer?.id).toBe('x1');
    expect(b.drawsUtility).toBe(true);
    // the utility stands above its transformer
    expect(b.cxU).toBe(b.cxI);
    expect(b.incomerDeviceId).toBe('d-inc1');
    expect(leaves(m)).toHaveLength(3);
    expect(m.items.filter((i) => i.kind === 'group').map((i) => i.id)).toEqual(['a1']);
    expect(m.meterDeviceIds).toEqual(['d-inc1', 'd-m1-1', 'd-m1-2', 'd-m1-3']);
  });

  it('draws one branch per transformer and never overlaps them', () => {
    const m = layoutOneLine(twoBranch(2, 4));
    expect(m.branches.map((b) => b.transformer?.id)).toEqual(['x1', 'x2']);
    expect(m.branches.map((b) => b.drawsUtility)).toEqual([true, false]);
    const [a, b] = m.branches as [(typeof m.branches)[number], (typeof m.branches)[number]];
    expect(b.x0).toBeGreaterThanOrEqual(a.x1);
    expect(b.cxI).toBeGreaterThan(a.cxI);
    expect(overlappingLeaves(m)).toEqual([]);
    expect(leaves(m)).toHaveLength(8);
    // each branch's bus stays inside its own x range
    for (const br of m.branches) {
      expect(br.busX1).toBeGreaterThanOrEqual(br.x0);
      expect(br.busX2).toBeLessThanOrEqual(br.x1);
    }
    expect(m.width).toBeGreaterThanOrEqual(b.x1);
  });

  it('draws no supply or transformer when none is configured (DEV-010)', () => {
    const m = layoutOneLine(flat(3));
    expect(m.branches).toHaveLength(1);
    expect(m.branches[0]!.supply).toBeNull();
    expect(m.branches[0]!.transformer).toBeNull();
    expect(m.branches[0]!.cxU).toBeNull();
    expect(leaves(m)).toHaveLength(3);
  });

  it('hides retired meters and groups left empty by it, and never counts them', () => {
    const h = tree([
      { id: 'site', parent: null, kind: 'site' },
      { id: 'a', parent: 'site', kind: 'area', name: 'Area A' },
      { id: 'm1', parent: 'a', kind: 'meter' },
      { id: 'm2', parent: 'a', kind: 'meter', retired: true },
      { id: 'b', parent: 'site', kind: 'area', name: 'Area B' },
      { id: 'm3', parent: 'b', kind: 'meter', retired: true },
    ]);
    const m = layoutOneLine(h);
    expect(m.meterDeviceIds).toEqual(['d-m1']);
    expect(m.items.map((i) => i.id)).toEqual(['a', 'm1']);
    const a = m.items.find((i) => i.id === 'a')!;
    expect(a.sumDeviceIds).toEqual(['d-m1']);
    expect(a.busDeviceIds).toEqual(['d-m1']);
  });

  it('a retired incomer leaves no incomer meter', () => {
    const h = tree([
      { id: 'site', parent: null, kind: 'site' },
      { id: 'inc', parent: 'site', kind: 'meter', total: true, retired: true },
      { id: 'm1', parent: 'site', kind: 'meter' },
    ]);
    const b = layoutOneLine(h).branches[0]!;
    expect(b.incomerDeviceId).toBeNull();
    expect(b.totalDeviceIds).toEqual(['d-m1']);
  });

  it('an area with its own total meter sums that meter only (the ancestor wins)', () => {
    const h = tree([
      { id: 'site', parent: null, kind: 'site' },
      { id: 'a', parent: 'site', kind: 'area' },
      { id: 'at', parent: 'a', kind: 'meter', total: true },
      { id: 'm1', parent: 'a', kind: 'meter' },
      { id: 'm2', parent: 'a', kind: 'meter' },
    ]);
    const a = layoutOneLine(h).items.find((i) => i.id === 'a')!;
    expect(a.node.deviceId).toBe('d-at');
    expect(a.sumDeviceIds).toEqual(['d-at']);
    expect(a.busDeviceIds).toEqual(['d-m1', 'd-m2']);
  });

  it('an area holding only its total meter is drawn as one metered leaf', () => {
    const h = tree([
      { id: 'site', parent: null, kind: 'site' },
      { id: 'a', parent: 'site', kind: 'area', name: 'Pumps' },
      { id: 'at', parent: 'a', kind: 'meter', total: true },
    ]);
    const m = layoutOneLine(h);
    expect(m.items).toHaveLength(1);
    expect(m.items[0]!.kind).toBe('leaf');
    expect(m.items[0]!.node.name).toBe('Pumps');
  });

  it('gives every leaf its own slot at any shape, centres groups on their children', () => {
    for (const [areas, per] of [
      [1, 1],
      [2, 6],
      [6, 2],
      [4, 9],
    ] as const) {
      const s: Parameters<typeof tree>[0] = [{ id: 'site', parent: null, kind: 'site' }];
      for (let a = 0; a < areas; a += 1) {
        s.push({
          id: `a${a}`,
          parent: 'site',
          kind: 'area',
          name: `A very long area name number ${a}`,
        });
        for (let i = 0; i < per; i += 1)
          s.push({
            id: `m${a}-${i}`,
            parent: `a${a}`,
            kind: 'meter',
            name: `Press line ${a}-${i} long name`,
          });
      }
      const m = layoutOneLine(tree(s));
      expect(overlappingLeaves(m)).toEqual([]);
      for (const g of m.items.filter((i) => i.kind === 'group')) {
        const first = g.children[0]!;
        const last = g.children[g.children.length - 1]!;
        expect(g.cx).toBeCloseTo((first.cx + last.cx) / 2);
      }
      for (const it of m.items) {
        expect(it.x0).toBeGreaterThanOrEqual(0);
        expect(it.x0 + it.w).toBeLessThanOrEqual(m.width);
      }
      expect(m.height).toBeGreaterThan(M.busY);
    }
  });

  it('nests areas inside areas', () => {
    const h = tree([
      { id: 'site', parent: null, kind: 'site' },
      { id: 'a', parent: 'site', kind: 'area' },
      { id: 'f', parent: 'a', kind: 'feeder' },
      { id: 'm1', parent: 'f', kind: 'meter' },
      { id: 'm2', parent: 'a', kind: 'meter' },
    ]);
    const m = layoutOneLine(h);
    const a = m.items.find((i) => i.id === 'a')!;
    expect(a.children.map((c) => c.id)).toEqual(['f', 'm2']);
    expect(a.sumDeviceIds).toEqual(['d-m1', 'd-m2']);
    expect(m.height).toBeGreaterThan(M.busY + 2 * M.busRel);
  });

  it('cuts a long name with an ellipsis', () => {
    expect(clip('abc', 3)).toBe('abc');
    expect(clip('abcd', 3)).toBe('ab…');
  });

  it('a supply with no transformer feeds the site children directly', () => {
    const h = tree([
      { id: 'site', parent: null, kind: 'site' },
      { id: 'sup', parent: 'site', kind: 'supply', name: 'Utility' },
      { id: 'm1', parent: 'site', kind: 'meter' },
    ]);
    const m = layoutOneLine(h);
    expect(m.branches).toHaveLength(1);
    expect(m.branches[0]!.supply?.id).toBe('sup');
    expect(m.branches[0]!.transformer).toBeNull();
    expect(leaves(m)).toHaveLength(1);
  });

  it('lays out 1, 10 and 200 meters, 200 in under 500 ms', () => {
    for (const n of [1, 10, 200]) {
      const h = twoBranch(2, Math.ceil(n / 2));
      const t0 = performance.now();
      const m = layoutOneLine(h);
      const ms = performance.now() - t0;
      expect(leaves(m).length).toBe(2 * Math.ceil(n / 2));
      expect(overlappingLeaves(m)).toEqual([]);
      if (n === 200) expect(ms).toBeLessThan(500);
    }
    const flat200 = layoutOneLine(flat(200));
    expect(leaves(flat200)).toHaveLength(200);
  });
});

/** Strict overlap of two rectangles (touching edges do not count). */
const hits = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** Everything a plate must stay clear of: other plates, the buses, the load symbols and names, the edges. */
function plateClashes(m: OneLineModel): string[] {
  const { plates } = itemBoxes(m);
  const lines: Box[] = [];
  for (const b of m.branches)
    lines.push({ id: `bus ${b.key}`, x0: b.busX1, x1: b.busX2, y0: M.busY - 1, y1: M.busY + 1 });
  for (const it of m.items)
    if (it.kind === 'group')
      lines.push({
        id: `bus ${it.id}`,
        x0: it.busX1,
        x1: it.busX2,
        y0: it.busY - 1,
        y1: it.busY + 1,
      });
  const out: string[] = [];
  plates.forEach((p, i) => {
    for (const q of [...plates.slice(i + 1), ...lines])
      if (hits(p, q)) out.push(`${p.id} x ${q.id}`);
    if (p.x0 < 0 || p.x1 > m.width || p.y1 > m.height) out.push(`${p.id} outside`);
  });
  return out;
}

/** An area with its own meter inside an area with its own meter. */
const nestedMetered = tree([
  { id: 'site', parent: null, kind: 'site' },
  { id: 'a', parent: 'site', kind: 'area', name: 'Spinning' },
  { id: 'at', parent: 'a', kind: 'meter', total: true },
  { id: 'f', parent: 'a', kind: 'area', name: 'Ring frames' },
  { id: 'ft', parent: 'f', kind: 'meter', total: true },
  { id: 'm1', parent: 'f', kind: 'meter' },
  { id: 'm2', parent: 'f', kind: 'meter' },
  { id: 'm3', parent: 'a', kind: 'meter' },
]);

describe('room for the meter plates (FP-4)', () => {
  it('gives a plate 240 x 162 and an area the room for its name of two lines above what is below', () => {
    expect([M.plateW, M.plateH, M.plateTop, M.slot]).toEqual([240, 162, 44, 252]);
    // the second line ends above the area's own plate (and its ring) and above its sub-bus
    const nameEnd = M.nameTop + M.nameLine + 4;
    expect(nameEnd).toBeLessThan(M.groupPlateTop - 3);
    expect(nameEnd).toBeLessThan(M.busRel - 2);
    expect(M.busRelMetered).toBeGreaterThan(M.groupPlateTop + M.plateH + 19);
    expect(M.leafH).toBeGreaterThan(M.plateTop + M.plateH + 19);
  });

  it('puts a sub-bus lower only under an area that has its own meter', () => {
    const m = layoutOneLine(nestedMetered);
    const a = m.items.find((i) => i.id === 'a')!;
    const f = m.items.find((i) => i.id === 'f')!;
    expect(a.busY - a.y0).toBe(M.busRelMetered);
    expect(f.busY - f.y0).toBe(M.busRelMetered);
    const plain = layoutOneLine(twoBranch(1, 2)).items.find((i) => i.id === 'a1')!;
    expect(plain.busY - plain.y0).toBe(M.busRel);
  });

  it.each([
    ['1 meter', flat(1)],
    ['10 meters', twoBranch(2, 5)],
    ['200 meters', twoBranch(2, 100)],
    ['300 meters', flat(300)],
    ['two transformers', twoBranch(2, 4)],
    ['an area with its own meter inside another', nestedMetered],
    [
      'no supply, with an incomer',
      tree([
        { id: 'site', parent: null, kind: 'site' },
        { id: 'inc', parent: 'site', kind: 'meter', total: true },
        { id: 'm1', parent: 'site', kind: 'meter' },
      ]),
    ],
    [
      'an incomer alone',
      tree([
        { id: 'site', parent: null, kind: 'site' },
        { id: 'inc', parent: 'site', kind: 'meter', total: true },
      ]),
    ],
  ])('%s: a plate for every meter, none overlapping anything', (_name, h) => {
    const m = layoutOneLine(h);
    expect(itemBoxes(m).plates.map((p) => p.id)).toEqual(expect.arrayContaining(m.meterDeviceIds));
    expect(itemBoxes(m).plates).toHaveLength(m.meterDeviceIds.length);
    expect(plateClashes(m)).toEqual([]);
  });

  it('leaves clearly more space between two areas than between two meters of one area', () => {
    const area = (id: string, parent: string) => ({ id, parent, kind: 'area' as const });
    const meter = (id: string, parent: string) => ({ id, parent, kind: 'meter' as const });
    const m = layoutOneLine(
      tree([
        { id: 'site', parent: null, kind: 'site' },
        area('a', 'site'),
        meter('a1', 'a'),
        meter('a2', 'a'),
        area('b', 'site'),
        area('c', 'b'),
        meter('c1', 'c'),
        meter('c2', 'c'),
        meter('b1', 'b'),
      ]),
    );
    const plate = (id: string) => itemBoxes(m).plates.find((p) => p.id === `d-${id}`)!;
    const gap = (l: string, r: string) => plate(r).x0 - plate(l).x1;
    const inOne = gap('a1', 'a2');
    expect(gap('c1', 'c2')).toBe(inOne);
    // two areas side by side, an area in an area beside its sister meter
    expect(gap('a2', 'c1')).toBeGreaterThanOrEqual(3 * inOne);
    expect(gap('c2', 'b1')).toBeGreaterThanOrEqual(2 * inOne);
  });

  it('keeps room beside the incomer plate for the arrow and the status, in its own branch', () => {
    const fed = layoutOneLine(twoBranch(2, 1));
    const [a, b] = fed.branches;
    expect(a!.cxI - a!.x0).toBeGreaterThanOrEqual(M.plateW / 2);
    expect(a!.x1).toBeGreaterThanOrEqual(a!.cxI + M.plateW / 2 + 12 + M.plateW);
    expect(b!.x0).toBeGreaterThanOrEqual(a!.x1);
  });

  it('names the look of a plate by its width on screen: never the compact one', () => {
    for (const w of [0, 149, 199.9, 200, 204, 319.9]) expect(plateSizeFor(w)).toBe('diagram');
    expect(plateSizeFor(320)).toBe('full');
  });
});

describe('an area name beside its drop wire', () => {
  it('breaks between words into two lines at most and cuts what is longer', () => {
    expect(nameLines('Utilities', 124)).toEqual(['Utilities']);
    expect(nameLines('Weaving Shed North', 124)).toEqual(['Weaving Shed', 'North']);
    const [first, second] = nameLines('Production and Finishing Department Block', 124);
    expect(first).toBe('Production and');
    expect(second).toMatch(/^Finishing.*…$/);
    const word = nameLines('Supercalifragilisticexpialidocious', 124);
    expect(word).toHaveLength(1);
    expect(word[0]).toMatch(/^Super.*…$/);
    for (const line of [first!, second!, ...word, ...nameLines('WWWW WWWWWWWWWWWWWWWW', 124)])
      expect(nameWidth(line)).toBeLessThanOrEqual(124);
  });

  /** A small seeded generator, so that a failing tree can be drawn again. */
  const random = (seed: number) => () =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const WORDS = ['A', 'Utilities', 'Compressed', 'Air', 'WWWWWWWW', 'Ring', 'Department', 'No. 12'];

  function randomTree(seed: number) {
    const r = random(seed);
    const pick = (n: number) => Math.floor(r() * n);
    const name = () =>
      Array.from({ length: 1 + pick(5) }, () => WORDS[pick(WORDS.length)]).join(' ');
    const s: Parameters<typeof tree>[0] = [{ id: 'site', parent: null, kind: 'site' }];
    let n = 0;
    const fill = (parent: string, depth: number) => {
      for (let i = 1 + pick(3); i > 0; i -= 1) {
        const id = `n${(n += 1)}`;
        if (depth < 3 && r() < 0.45) {
          s.push({ id, parent, kind: 'area', name: name() });
          if (r() < 0.4) s.push({ id: `${id}t`, parent: id, kind: 'meter', total: true });
          fill(id, depth + 1);
        } else s.push({ id, parent, kind: 'meter', name: name() });
      }
    };
    if (r() < 0.5) s.push({ id: 'inc', parent: 'site', kind: 'meter', total: true });
    fill('site', 0);
    return tree(s);
  }

  it('lies on no plate, bus, wire, breaker or other name, in random trees', () => {
    let names = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const m = layoutOneLine(randomTree(seed));
      const taken: Box[] = [...itemBoxes(m).plates];
      const own: Box[] = [];
      const line = (id: string, x0: number, x1: number, y0: number, y1: number) =>
        taken.push({ id, x0, x1, y0, y1 });
      for (const b of m.branches) line(`bus ${b.key}`, b.busX1, b.busX2, M.busY - 2, M.busY + 2);
      for (const it of m.items) {
        // the drop wire and the breaker of every item
        const end = it.kind === 'group' ? it.busY : it.y0 + M.plateTop;
        line(`wire ${it.id}`, it.cx - 1.1, it.cx + 1.1, it.y0, end);
        line(`breaker ${it.id}`, it.cx - 7, it.cx + 7, it.y0 + M.breaker, it.y0 + M.breaker + 24);
        if (it.kind !== 'group') continue;
        line(`bus ${it.id}`, it.busX1, it.busX2, it.busY - 2, it.busY + 2);
        const n = areaName(it);
        const box = {
          id: `name ${it.id}`,
          x0: n.x - 2,
          x1: n.x + Math.max(...n.lines.map(nameWidth)) + 2,
          y0: n.y - FONT,
          y1: n.y + (n.lines.length - 1) * M.nameLine + 4,
        };
        expect(box.x1, `seed ${seed} ${it.id} leaves its slot`).toBeLessThanOrEqual(it.x0 + it.w);
        own.push(box);
      }
      own.forEach((p, i) => {
        const clash = [...taken, ...own.slice(i + 1)].filter((q) => hits(p, q)).map((q) => q.id);
        expect(clash, `seed ${seed} ${p.id}`).toEqual([]);
      });
      expect(plateClashes(m), `seed ${seed}`).toEqual([]);
      names += own.length;
    }
    expect(names).toBeGreaterThan(300);
  });
});
