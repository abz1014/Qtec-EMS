import { describe, expect, it } from 'vitest';
import {
  areaName,
  arrangeOneLine,
  BARE_BUS_Y,
  clip,
  FONT,
  itemBoxes,
  layoutOneLine,
  MEASURES,
  METERED_STATUS,
  nameLines,
  nameWidth,
  tagText,
  needs,
  overlappingLeaves,
  SPARE,
  SRC_MAX,
  type Box,
  type OneLineModel,
  type Spot,
} from './layout';
import { breakerNames, busTitleText, NO_SUPPLY, supplyLines, transformerLines } from './labels';
import { BREAKER, EQUIPMENT_SIZE, TRANSFORMER, type EquipmentKind } from './symbols';
import { OWNER_METER } from '@/design/faceplate';
import { mockHierarchy } from '@/shared/api/mock/handlers/hierarchy';
import { plantOf, type PlantId } from '@/shared/api/mock/plants';
const M = MEASURES.m;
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
    // the utility stands above its transformer, over the main meter
    expect(b.head.picture!.cx).toBe(b.cxI);
    expect(b.head.transformer!.cx).toBe(b.cxI);
    expect(b.head.picture!.y).toBeLessThan(b.head.transformer!.cy);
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
    // two branches with loads: a bus each, inside its branch's x range and apart from the other
    expect(m.groups.map((g) => g.branches.map((br) => br.key))).toEqual([['sup/x1'], ['sup/x2']]);
    for (const g of m.groups) {
      const [br] = g.branches;
      expect(g.busX1).toBeGreaterThanOrEqual(br!.x0);
      expect(g.busX2).toBeLessThanOrEqual(br!.x1);
    }
    expect(m.groups[1]!.busX1).toBeGreaterThan(m.groups[0]!.busX2);
    expect(m.groups.map((g) => g.named)).toEqual(['Transformer 1', 'Transformer 2']);
    expect(m.width).toBeGreaterThanOrEqual(b.x1);
  });

  it('draws no supply or transformer when none is configured (DEV-010)', () => {
    const m = layoutOneLine(flat(3));
    expect(m.branches).toHaveLength(1);
    expect(m.branches[0]!.supply).toBeNull();
    expect(m.branches[0]!.transformer).toBeNull();
    expect(m.branches[0]!.head.picture).toBeNull();
    expect(m.branches[0]!.head.transformer).toBeNull();
    expect(m.branches[0]!.head.wires).toEqual([]);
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
      expect(m.height).toBeGreaterThan(m.busY);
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
    expect(m.height).toBeGreaterThan(BARE_BUS_Y + 2 * M.busRel);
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
  for (const g of m.groups)
    lines.push({ id: `bus ${g.key}`, x0: g.busX1, x1: g.busX2, y0: m.busY - 1, y1: m.busY + 1 });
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
  it.each(['l', 'm', 's'] as const)(
    'gives an area in size %s room for its name of two lines',
    (size) => {
      const at = MEASURES[size];
      // the second line ends above the area's own plate (and its ring) and above its sub-bus
      const nameEnd = at.nameTop + at.nameLine + 3;
      expect(nameEnd).toBeLessThan(at.groupPlateTop - at.ring);
      expect(nameEnd).toBeLessThan(at.busRel - 2);
      expect(at.busRelMetered).toBeGreaterThan(at.groupPlateTop + at.plateH + at.statusBelow);
      expect(at.leafH).toBeGreaterThanOrEqual(at.plateTop + at.plateH + at.statusBelow - 2);
    },
  );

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
    // close to: the positions are fractions, since the pictures' scale is one
    expect(gap('c1', 'c2')).toBeCloseTo(inOne);
    // two areas side by side, an area in an area beside its sister meter
    expect(gap('a2', 'c1')).toBeGreaterThanOrEqual(3 * inOne);
    expect(gap('c2', 'b1')).toBeGreaterThanOrEqual(2 * inOne);
  });

  it('keeps room beside the incomer plate for the arrow and the status, in its own branch', () => {
    const fed = layoutOneLine(twoBranch(2, 1));
    const [a, b] = fed.branches;
    expect(a!.cxI - a!.x0).toBeGreaterThanOrEqual(M.plateW / 2);
    // the arrow is beside the plate, the status under it and right of the wire
    expect(a!.x1).toBeGreaterThanOrEqual(a!.cxI + M.plateW / 2 + 8 + 26 * M.arrowK);
    expect(a!.x1).toBeGreaterThanOrEqual(a!.cxI + METERED_STATUS.gap + METERED_STATUS.room);
    expect(b!.x0).toBeGreaterThanOrEqual(a!.x1);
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
      for (const g of m.groups) line(`bus ${g.key}`, g.busX1, g.busX2, m.busY - 2, m.busY + 2);
      for (const it of m.items) {
        // the drop wire and the breaker of every item
        const end = it.kind === 'group' ? it.busY : it.y0 + M.plateTop;
        line(`wire ${it.id}`, it.cx - 1.1, it.cx + 1.1, it.y0, end);
        const half = (BREAKER.w / 2) * M.breakerK;
        const foot = it.y0 + M.breaker + BREAKER.h * M.breakerK;
        line(`breaker ${it.id}`, it.cx - half, it.cx + half, it.y0 + M.breaker, foot);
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
        // a name may use free room beyond its area's column: it has to lie on nothing, checked below
        expect(box.x1, `seed ${seed} ${it.id} leaves the drawing`).toBeLessThanOrEqual(m.width);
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

/* ---------------- the owner's picture: several sources on one bus, and nothing on top of anything ---------- */

type Spec = Parameters<typeof tree>[0];
type Extra = Record<
  string,
  { supplyType?: 'solar' | 'generator'; ratingKv?: number; ratingKva?: number }
>;

/**
 * Utility 11 kV with transformer, main meter and `loads` meters; solar and generator with a main meter only.
 * `solarTx`: the solar supply holds a transformer, the only form Setup can store today.
 */
function plant(loads = 4, solarTx = false) {
  const s: Spec = [
    { id: 'site', parent: null, kind: 'site' },
    { id: 'grid', parent: 'site', kind: 'supply', name: 'Utility' },
    { id: 'tx', parent: 'grid', kind: 'transformer', name: 'Transformer 1' },
    { id: 'inc', parent: 'tx', kind: 'meter', total: true, name: 'Main incomer' },
  ];
  for (let i = 1; i <= loads; i += 1)
    s.push({ id: `m${i}`, parent: 'tx', kind: 'meter', name: `Load ${i}` });
  s.push({ id: 'pv', parent: 'site', kind: 'supply', name: 'Solar plant' });
  if (solarTx) s.push({ id: 'pvx', parent: 'pv', kind: 'transformer', name: 'Solar transformer' });
  s.push({ id: 'pvm', parent: solarTx ? 'pvx' : 'pv', kind: 'meter', total: true, name: 'Solar' });
  s.push({ id: 'gen', parent: 'site', kind: 'supply', name: 'Generator' });
  s.push({ id: 'genm', parent: 'gen', kind: 'meter', total: true, name: 'Generator' });
  const extra: Extra = {
    grid: { ratingKv: 11 },
    tx: { ratingKva: 1600 },
    pv: { supplyType: 'solar' },
    pvx: { ratingKva: 500 },
    gen: { supplyType: 'generator' },
  };
  const h = tree(s);
  return { ...h, nodes: h.nodes.map((n) => ({ ...n, ...extra[n.id] })) };
}

/** Where the last thing above a head's breaker ends: the transformer's foot, else the picture's. */
function headFoot(b: OneLineModel['branches'][number]) {
  const t = b.head.transformer;
  if (t) return t.cy + (TRANSFORMER.h * t.k) / 2;
  const p = b.head.picture!;
  const kind = b.supply!.supplyType ?? 'utility';
  return p.y + EQUIPMENT_SIZE[kind].h * p.k;
}

/** Every plate, status, name, tag, symbol and arrow as a box; buses and wires as thin boxes. */
function drawing(o: OneLineModel) {
  const at = MEASURES[o.size];
  const solid: Box[] = [...itemBoxes(o).plates];
  const words: Box[] = [];
  const lines: Box[] = [];
  const box = (id: string, x0: number, x1: number, y0: number, y1: number) => ({
    id,
    x0,
    x1,
    y0,
    y1,
  });
  const text = (id: string, p: Spot, str: string, font: number) => {
    const w = nameWidth(str, font);
    const x0 = p.anchor === 'start' ? p.x : p.anchor === 'end' ? p.x - w : p.x - w / 2;
    words.push(box(id, x0, x0 + w, p.y - font * 0.8, p.y + font * 0.2));
  };
  const named = (id: string, p: Spot, name: string, details: string[]) => {
    text(id, p, clip(name, SRC_MAX), at.srcFont);
    details.forEach((d, i) =>
      text(`${id} ${i}`, { ...p, y: p.y + (i + 1) * at.detailLine }, d, at.detailFont),
    );
  };
  const symbol = (id: string, cx: number, cy: number, w: number, h: number, lying: boolean) =>
    solid.push(
      box(
        id,
        cx - (lying ? h : w) / 2,
        cx + (lying ? h : w) / 2,
        cy - (lying ? w : h) / 2,
        cy + (lying ? w : h) / 2,
      ),
    );
  // status words under a plate: centred, or right of the wire that runs on below the plate
  const status = (id: string, cx: number, plateTop: number, onWire: boolean) => {
    const x0 = onWire ? cx + METERED_STATUS.gap : cx - at.plateW / 2;
    const y = plateTop + at.plateH + at.statusBelow;
    const w = onWire ? METERED_STATUS.room : at.plateW;
    words.push(box(`status ${id}`, x0, x0 + w, y - at.statusFont * 0.8, y + at.statusFont * 0.2));
  };
  // the longest name there can be, on every node: the widest each breaker's tag can get
  const names = breakerNames({
    ...o,
    source: {
      ...o.source,
      nodes: o.source.nodes.map((n) => ({ ...n, breakerName: 'W'.repeat(16) })),
    },
  });
  const breaker = (
    key: string,
    b: NonNullable<OneLineModel['branches'][number]['head']['breaker']>,
  ) => {
    const k = at.breakerK;
    symbol(`breaker ${key}`, b.cx, b.cy, BREAKER.w * k, BREAKER.h * k, b.lying);
    const tag = tagText(names.get(key) ?? '', b.room, at.tagFont);
    if (tag) text(`tag ${key}`, b.tag, tag, at.tagFont);
  };
  const path = (id: string, d: string) => {
    let x = 0;
    let y = 0;
    for (const [, c, a, b] of d.matchAll(/([MHV])(-?[\d.]+)(?: (-?[\d.]+))?/g)) {
      const nx = c === 'V' ? x : Number(a);
      const ny = c === 'M' ? Number(b) : c === 'V' ? Number(a) : y;
      if (c !== 'M')
        lines.push(
          box(
            id,
            Math.min(x, nx) - 1,
            Math.max(x, nx) + 1,
            Math.min(y, ny) - 1,
            Math.max(y, ny) + 1,
          ),
        );
      x = nx;
      y = ny;
    }
  };
  for (const b of o.branches) {
    const { head: h, supply: s, transformer: t } = b;
    if (h.picture) {
      const size = EQUIPMENT_SIZE[s!.supplyType ?? 'utility'];
      const { cx, y, k } = h.picture;
      solid.push(
        box(`picture ${b.key}`, cx - (size.w * k) / 2, cx + (size.w * k) / 2, y, y + size.h * k),
      );
    }
    if (h.supplyLabel) named(`supply ${b.key}`, h.supplyLabel, s!.name, supplyLines(s!));
    if (h.transformer) {
      const { cx, cy, k, lying } = h.transformer;
      symbol(`transformer ${b.key}`, cx, cy, TRANSFORMER.w * k, TRANSFORMER.h * k, lying);
    }
    if (h.transformerLabel)
      named(`transformer name ${b.key}`, h.transformerLabel, t!.name, transformerLines(t!));
    if (h.breaker) breaker(`branch:${b.key}`, h.breaker);
    h.wires.forEach((d) => path(`wire ${b.key}`, d));
    if (b.incomerDeviceId) {
      status(b.key, b.cxI, o.incomerTop, true);
      const x = b.cxI + at.plateW / 2 + 8 * at.arrowK;
      const y = o.incomerTop + 8 * at.arrowK;
      solid.push(box(`arrow ${b.key}`, x, x + 26 * at.arrowK, y, y + 26 * at.arrowK));
    }
  }
  for (const it of o.items) {
    breaker(it.id, it.breaker);
    path(`wire ${it.id}`, it.wire);
    if (it.kind === 'leaf') status(it.id, it.cx, it.y0 + at.plateTop, false);
  }
  o.wires.forEach((w) => path(`wire ${w.key}`, w.d));
  for (const g of o.groups) {
    text(`bus name ${g.key}`, g.busLabel, busTitleText(396, g.named), at.srcFont);
    lines.push(box(`bus ${g.key}`, g.busX1, g.busX2, o.busY - 2, o.busY + 2));
  }
  return { solid, words, lines };
}

/** What lies on what: plates, symbols and words on each other; words on a bus or wire; anything outside. */
function overlaps(o: OneLineModel): string[] {
  const { solid, words, lines } = drawing(o);
  const all = [...solid, ...words];
  const out: string[] = [];
  all.forEach((p, i) => {
    for (const q of all.slice(i + 1)) if (hits(p, q)) out.push(`${p.id} x ${q.id}`);
    if (p.x0 < 0 || p.y0 < 0 || p.x1 > o.width || p.y1 > o.height) out.push(`${p.id} outside`);
  });
  for (const p of words) for (const q of lines) if (hits(p, q)) out.push(`${p.id} x ${q.id}`);
  return out;
}

const PICTURE_CARD = { w: 1640, h: 830 };

describe('sources that feed one bus', () => {
  it.each([
    ['as drawn by the owner', false],
    ['with a transformer in the solar supply', true],
  ])('%s: one group, one bus, main meters first', (_name, solarTx) => {
    const o = layoutOneLine(plant(4, solarTx), PICTURE_CARD);
    expect(o.size).toBe('l');
    expect(o.groups).toHaveLength(1);
    const g = o.groups[0]!;
    expect(g.branches).toHaveLength(3);
    expect(g.named).toBeNull();
    expect(o.meterDeviceIds).toEqual(['d-inc', 'd-pvm', 'd-genm', 'd-m1', 'd-m2', 'd-m3', 'd-m4']);
    for (const b of g.branches) {
      expect(b.cxI).toBeGreaterThanOrEqual(g.busX1);
      expect(b.cxI).toBeLessThanOrEqual(g.busX2);
      expect(b.head.wires.at(-1)!.endsWith(`V${o.busY}`)).toBe(true);
    }
    for (const it of g.items) {
      expect(it.cx).toBeGreaterThanOrEqual(g.busX1);
      expect(it.cx).toBeLessThanOrEqual(g.busX2);
      expect(it.wire.startsWith(`M${it.cx} ${o.busY}V`)).toBe(true);
    }
    // all heads end on one line
    for (const b of g.branches) {
      expect(headFoot(b), b.key).toBeCloseTo(headFoot(g.branches[0]!));
      expect(b.head.breaker!.cy, b.key).toBe(g.branches[0]!.head.breaker!.cy);
    }
    expect(needs(o).w).toBeLessThanOrEqual(PICTURE_CARD.w);
    expect(needs(o).h).toBeLessThanOrEqual(PICTURE_CARD.h);
  });

  it('joins solar and generator to the utility also when several of them have loads', () => {
    const h = plant(2);
    const nodes = [
      ...h.nodes,
      { ...h.nodes.find((n) => n.id === 'm1')!, id: 'p1', deviceId: 'd-p1', parentId: 'pv' },
    ];
    const o = layoutOneLine({ ...h, nodes }, PICTURE_CARD);
    expect(o.groups.map((g) => g.items.map((i) => i.id))).toEqual([['m1', 'm2', 'p1']]);
    expect(o.meterDeviceIds).toEqual(['d-inc', 'd-pvm', 'd-genm', 'd-m1', 'd-m2', 'd-p1']);
    expect(layoutOneLine(twoBranch(2, 2)).groups).toHaveLength(2);
  });

  it.each([20, 30])('%i meters and the three supplies need no scrolling in 1640 x 780', (n) => {
    const card = { w: 1640, h: 780 };
    const o = layoutOneLine(plant(n), card);
    expect(o.meterDeviceIds).toHaveLength(n + 3);
    expect(o.groups).toHaveLength(1);
    expect(needs(o).w).toBeLessThanOrEqual(card.w);
    expect(needs(o).h).toBeLessThanOrEqual(card.h);
    expect(overlaps(o)).toEqual([]);
  });

  it('keeps the choice on screen while it fits, and leaves it only for one with room to spare', () => {
    const h = plant(4);
    const big = layoutOneLine(h, PICTURE_CARD);
    const small = layoutOneLine(h, { w: 900, h: 600 });
    expect(small.size).not.toBe('l');
    const just = { w: Math.ceil(needs(big).w) + 1, h: Math.ceil(needs(big).h) + 1 };
    expect(layoutOneLine(h, just).size).toBe('l');
    // L fits without room to spare: the size M on screen is not left for it
    const held = { size: 'm', head: 'stacked', rows: 1 } as const;
    expect(layoutOneLine(h, just, held).choice).toEqual(held);
    const spare = { w: just.w + SPARE, h: just.h + SPARE };
    expect(layoutOneLine(h, spare, held).choice).toEqual(big.choice);
    // S is left for M, which is better and does have the room
    const next = layoutOneLine(h, just, small.choice);
    expect(small.size).toBe('s');
    expect(next.choice).toEqual(held);
    expect(needs(next).w).toBeLessThanOrEqual(just.w - SPARE);
    expect(needs(next).h).toBeLessThanOrEqual(just.h - SPARE);
    expect(layoutOneLine(h, just, big.choice).choice).toEqual(big.choice);
  });
});

describe('no plate, name or tag on another', () => {
  const PLANTS = [
    ['the picture', plant(4)],
    ['solar with a transformer', plant(4, true)],
    ['20 meters', plant(20)],
    ['two transformers', twoBranch(2, 4)],
  ] as const;

  it.each(PLANTS)('%s: at the size its card takes', (_name, h) => {
    expect(overlaps(layoutOneLine(h, PICTURE_CARD))).toEqual([]);
  });

  it.each(PLANTS)('%s: at every size, stacked and beside', (_name, h) => {
    for (const size of ['l', 'm', 's'] as const)
      for (const head of ['stacked', 'beside'] as const) {
        if (size === 'l' && head === 'beside') continue;
        for (const rows of [1, 3])
          expect(
            overlaps(arrangeOneLine(h, { size, head, rows })),
            `${size} ${head} ${rows}`,
          ).toEqual([]);
      }
  });
});

it('the bus of the loose meters is as wide as its title "Supply not set, 396 V"', () => {
  const o = layoutOneLine(
    tree([
      { id: 'site', parent: null, kind: 'site' },
      { id: 'sup', parent: 'site', kind: 'supply' },
      { id: 't1', parent: 'sup', kind: 'transformer' },
      { id: 'a', parent: 't1', kind: 'meter' },
      { id: 't2', parent: 'sup', kind: 'transformer' },
      { id: 'b', parent: 't2', kind: 'meter' },
      { id: 'c', parent: 'site', kind: 'meter' },
    ]),
  );
  const g = o.groups.at(-1)!;
  expect(busTitleText(396, g.named)).toBe('Supply not set, 396 V');
  expect(g.busX2 - g.busX1).toBeGreaterThanOrEqual(
    nameWidth('Supply not set, 396 V', MEASURES[o.size].srcFont) - 0.001, // rounding of x2 - x1
  );
});

/* ---------------- which sources share a bus: the structure decides, never which meters are drawn ------------- */

interface Source {
  id: string;
  type?: 'solar' | 'generator';
  /** transformers under it; each gets its own main meter and loads */
  tx?: number;
  /** loads of each of its branches */
  loads?: number;
}

/** Supplies with a main meter per branch, and `loose` meters directly under the site. */
function site(sources: Source[], loose = 0) {
  const s: Spec = [{ id: 'site', parent: null, kind: 'site' }];
  const branch = (parent: string, loads: number) => {
    s.push({ id: `${parent}-main`, parent, kind: 'meter', total: true });
    for (let i = 1; i <= loads; i += 1)
      s.push({ id: `${parent}-load${i}`, parent, kind: 'meter', name: `Load ${i}` });
  };
  for (const { id, tx = 0, loads = 0 } of sources) {
    s.push({ id, parent: 'site', kind: 'supply' });
    if (!tx) branch(id, loads);
    for (let t = 1; t <= tx; t += 1) {
      s.push({ id: `${id}t${t}`, parent: id, kind: 'transformer', name: `TX ${id}${t}` });
      branch(`${id}t${t}`, loads);
    }
  }
  for (let i = 1; i <= loose; i += 1) s.push({ id: `free${i}`, parent: 'site', kind: 'meter' });
  const h = tree(s);
  const type = new Map(sources.map((x) => [x.id, x.type]));
  return {
    ...h,
    nodes: h.nodes.map((n) => (type.get(n.id) ? { ...n, supplyType: type.get(n.id) } : n)),
  };
}

const busesOf = (o: OneLineModel) => o.groups.map((g) => g.branches.map((b) => b.key));
const solar = (more: Partial<Source> = {}): Source => ({ id: 'pv', type: 'solar', ...more });
const diesel = (more: Partial<Source> = {}): Source => ({ id: 'gen', type: 'generator', ...more });

const BUSES: [string, ReturnType<typeof site>, string[][]][] = [
  ['two utilities, one loaded', site([{ id: 'u', loads: 2 }, { id: 'v' }]), [['u'], ['v']]],
  ['two utilities, none loaded', site([{ id: 'u' }, { id: 'v' }]), [['u'], ['v']]],
  ['two utility transformers, none loaded', site([{ id: 'u', tx: 2 }]), [['u/ut1'], ['u/ut2']]],
  [
    'utility, solar and generator, each with a transformer, none loaded',
    site([{ id: 'u', tx: 1 }, solar({ tx: 1 }), diesel({ tx: 1 })]),
    [['u/ut1', 'pv/pvt1', 'gen/gent1']],
  ],
  [
    'the same, loads under two of them',
    site([{ id: 'u', tx: 1, loads: 2 }, solar({ tx: 1, loads: 2 }), diesel({ tx: 1 })]),
    [['u/ut1', 'pv/pvt1', 'gen/gent1']],
  ],
  [
    'the same, loads under all three',
    site([{ id: 'u', tx: 1, loads: 2 }, solar({ tx: 1, loads: 2 }), diesel({ tx: 1, loads: 2 })]),
    [['u/ut1', 'pv/pvt1', 'gen/gent1']],
  ],
  [
    'two utilities and solar',
    site([{ id: 'u', loads: 2 }, { id: 'v' }, solar()]),
    [['u'], ['v'], ['pv']],
  ],
  [
    'two utility transformers and solar',
    site([{ id: 'u', tx: 2, loads: 1 }, solar({ loads: 1 })]),
    [['u/ut1'], ['u/ut2'], ['pv']],
  ],
  [
    'solar and generator without a utility',
    site([solar({ loads: 2 }), diesel()]),
    [['pv'], ['gen']],
  ],
  ['solar and generator without a utility or loads', site([solar(), diesel()]), [['pv'], ['gen']]],
  ['solar alone and loose meters', site([solar({ tx: 1 })], 2), [['pv/pvt1', 'site']]],
  [
    'loose meters beside a loaded utility',
    site([{ id: 'u', tx: 1, loads: 2 }], 2),
    [['u/ut1'], ['site']],
  ],
  ['loose meters beside an unloaded utility', site([{ id: 'u', tx: 1 }], 2), [['u/ut1', 'site']]],
  [
    'loose meters beside an unloaded utility and loaded solar',
    site([{ id: 'u', tx: 1 }, solar({ tx: 1, loads: 2 })], 2),
    [['u/ut1', 'pv/pvt1'], ['site']],
  ],
  [
    'loose meters beside two unloaded utilities',
    site(
      [
        { id: 'u', tx: 1 },
        { id: 'v', tx: 1 },
      ],
      2,
    ),
    [['u/ut1'], ['v/vt1'], ['site']],
  ],
  ['loose meters alone', site([], 3), [['site']]],
];

describe('which sources share a bus', () => {
  it.each(BUSES)('%s', (_name, h, buses) => {
    for (const size of ['l', 'm', 's'] as const)
      expect(busesOf(arrangeOneLine(h, { size, head: 'stacked', rows: 1 })), size).toEqual(buses);
  });

  it.each(BUSES)('%s: switching meters off changes no bus', (_name, h, buses) => {
    const branches = buses.flat().filter((key) => key !== 'site');
    const off = (ids: string[]) => ({
      ...h,
      retired: ids.map((id) => ({ id: `d-${id}`, name: id, enabled: false, nodeId: id })),
    });
    for (const key of branches) {
      const parent = key.split('/').at(-1)!;
      const loads = h.nodes.filter((n) => n.parentId === parent && n.id.includes('-load'));
      for (const ids of [loads.map((n) => n.id), [`${parent}-main`]])
        expect(busesOf(layoutOneLine(off(ids))), `${ids}`).toEqual(buses);
    }
    // all of them at once: only loose meters, when they are all off, are gone
    const all = h.nodes.filter((n) => n.kind === 'meter' && !n.id.startsWith('free'));
    if (branches.length) expect(busesOf(layoutOneLine(off(all.map((n) => n.id))))).toEqual(buses);
  });

  it('names a common bus beside the loose meters after the utility’s transformer', () => {
    const o = layoutOneLine(site([{ id: 'u', tx: 1 }, solar({ tx: 1, loads: 2 })], 2));
    expect(o.groups.map((g) => g.named)).toEqual(['TX u1', NO_SUPPLY]);
    expect(layoutOneLine(site([{ id: 'u', tx: 1 }, solar()])).groups[0]!.named).toBeNull();
  });

  const several = site(
    [{ id: 'u', tx: 1, loads: 3 }, solar({ tx: 1, loads: 4 }), diesel({ loads: 2 })],
    0,
  );
  const beside = site([{ id: 'u', tx: 1 }, solar({ tx: 1, loads: 3 }), diesel({ tx: 1 })], 3);

  it('hangs the loads of every branch from the common bus, in the order of Setup', () => {
    for (const size of ['l', 'm', 's'] as const) {
      const o = arrangeOneLine(several, { size, head: 'stacked', rows: 1 });
      const [g] = o.groups;
      const loads = ['ut1', 'pvt1', 'gen'].map((p) =>
        several.nodes.filter((n) => n.parentId === p && n.id.includes('-load')).map((n) => n.id),
      );
      expect(
        g!.branches.map((b) => b.items.map((i) => i.id)),
        size,
      ).toEqual(loads);
      expect(g!.branches.map((b) => b.roots.map((i) => i.id))).toEqual(loads);
      expect(g!.items.map((i) => i.id)).toEqual(loads.flat());
      for (const [i, it] of g!.items.entries()) {
        expect(it.cx).toBeGreaterThanOrEqual(g!.busX1);
        expect(it.cx).toBeLessThanOrEqual(g!.busX2);
        if (i)
          expect(it.x0).toBeGreaterThanOrEqual(g!.items[i - 1]!.x0 + g!.items[i - 1]!.w - 0.001);
      }
      // without a main meter a branch's total is its own loads only
      const own = arrangeOneLine(
        {
          ...several,
          retired: [{ id: 'd-pvt1-main', name: 'x', enabled: false, nodeId: 'pvt1-main' }],
        },
        { size, head: 'stacked', rows: 1 },
      );
      expect(own.branches[1]!.totalDeviceIds).toEqual(loads[1]!.map((id) => `d-${id}`));
    }
  });

  it('gives the wires of wrapped columns to their own branch', () => {
    const o = arrangeOneLine(several, { size: 'm', head: 'stacked', rows: 2 });
    expect(new Set(o.wires.map((w) => w.owner))).toEqual(new Set(['u/ut1', 'pv/pvt1', 'gen']));
    expect(new Set(o.wires.map((w) => w.key)).size).toBe(o.wires.length);
  });

  it.each([
    ['several loaded branches on one bus', several],
    ['a common bus and the loose meters beside it', beside],
  ])('%s: nothing lies on anything, and the second bus stands right of the first', (_name, h) => {
    for (const size of ['l', 'm', 's'] as const)
      for (const head of ['stacked', 'beside'] as const)
        for (const rows of [1, 2]) {
          if (size === 'l' && (head === 'beside' || rows > 1)) continue;
          const o = arrangeOneLine(h, { size, head, rows });
          const at = `${size} ${head} ${rows}`;
          expect(overlaps(o), at).toEqual([]);
          expect(plateClashes(o), at).toEqual([]);
          o.groups.slice(1).forEach((g, i) => {
            expect(g.busX1, at).toBeGreaterThan(o.groups[i]!.busX2);
          });
        }
  });
});

/* ---------------- the owner's rule: the pictures of the sources are the big things, the plates are not ------- */

/**
 * What is really drawn inside each picture's box of `EQUIPMENT_SIZE`, at scale 1: measured on screen (getBBox), and
 * to be measured again when a drawing in symbols.tsx changes.
 */
const INK: Record<EquipmentKind, { w: number; h: number }> = {
  utility: { w: 88, h: 138 },
  solar: { w: 138, h: 125 },
  generator: { w: 144, h: 114 },
};

describe('no plate is larger than a source that feeds it', () => {
  it.each(['l', 'm', 's'] as const)('size %s: in units, and on screen at "Fit"', (size) => {
    const at = MEASURES[size];
    expect([at.plateW, at.plateH]).toEqual([OWNER_METER.width, OWNER_METER.height]);
    for (const kind of ['utility', 'solar', 'generator'] as const) {
      expect(INK[kind].w, kind).toBeLessThanOrEqual(EQUIPMENT_SIZE[kind].w);
      expect(INK[kind].h, kind).toBeLessThanOrEqual(EQUIPMENT_SIZE[kind].h);
      expect(at.plateH, kind).toBeLessThanOrEqual(0.7 * INK[kind].h * at.picK);
    }
    expect(at.plateW).toBeLessThanOrEqual(INK.utility.w * at.picK);
    expect(at.plateW).toBeLessThanOrEqual(0.8 * INK.solar.w * at.picK);
    expect(at.plateW).toBeLessThanOrEqual(0.8 * INK.generator.w * at.picK);
    // one scale for plate and picture, so the ratios above hold at any zoom; "Fit" keeps the plate small too
    expect(at.plateW * at.fitMax).toBeLessThanOrEqual(180);
  });

  it.each(['l', 'm', 's'] as const)('size %s: every picture is drawn at that scale', (size) => {
    for (const head of ['stacked', 'beside'] as const) {
      if (size === 'l' && head === 'beside') continue;
      const o = arrangeOneLine(plant(4, true), { size, head, rows: 1 });
      expect(o.beside).toBe(head === 'beside');
      const drawn = o.branches.flatMap((b) => (b.head.picture ? [b.head.picture.k] : []));
      expect(drawn, head).toEqual([MEASURES[size].picK, MEASURES[size].picK, MEASURES[size].picK]);
    }
  });
});

describe('size L is spread over the card', () => {
  const h = plant(4);
  const even = (xs: number[]) => {
    for (let i = 2; i < xs.length; i += 1) expect(xs[i]! - xs[i - 1]!).toBeCloseTo(xs[1]! - xs[0]!);
  };

  it.each([1500, 1574, 1850, 2400])('a card %i wide: filled, up to 1600 units', (w) => {
    const card = { w, h: 891 };
    const o = layoutOneLine(h, card);
    expect(o.size).toBe('l');
    const scale = Math.min(card.w / o.width, card.h / o.height, MEASURES.l.fitMax);
    if (card.w / scale < 1600) expect(o.width * scale).toBeGreaterThan(card.w - 2 * scale);
    else expect(o.width).toBe(1600);
    // nothing reaches past the width that was spread over: the margins at both ends are the same
    const { busX1, busX2 } = o.groups[0]!;
    expect(Math.abs(busX1 - (o.width - busX2))).toBeLessThan(1);
    // the sources in even columns over the whole width, the loads evenly too
    const sources = o.branches.map((b) => b.cxI);
    even(sources);
    // within the unit that the drawing's width is rounded up by
    expect(Math.abs(sources[0]! - o.width / (2 * sources.length))).toBeLessThan(1);
    even(o.items.map((i) => i.cx));
  });

  it('keeps the choice while the card gets wider and narrower, and the width follows it', () => {
    let previous = layoutOneLine(h, { w: 1540, h: 891 });
    const up = Array.from({ length: 87 }, (_, i) => 1540 + i * 10);
    let last = previous.width;
    for (const w of up) {
      previous = layoutOneLine(h, { w, h: 891 }, previous.choice);
      expect(previous.choice, `${w}`).toEqual({ size: 'l', head: 'stacked', rows: 1 });
      expect(previous.width, `${w}`).toBeGreaterThanOrEqual(last);
      last = previous.width;
    }
    for (const w of [...up].reverse()) {
      previous = layoutOneLine(h, { w, h: 891 }, previous.choice);
      expect(previous.choice, `${w}`).toEqual({ size: 'l', head: 'stacked', rows: 1 });
      expect(previous.width, `${w}`).toBeLessThanOrEqual(last);
      last = previous.width;
    }
  });
});

describe('the practice plants on a 1920 x 1080 screen', () => {
  // the diagram area of the page in such a window, less 4 px each way (measured in the browser)
  const CARD = { w: 1574, h: 891 };

  it.each([
    ['image', 7],
    ['20', 20],
    ['30', 30],
  ] as const)('plant %s: all %i meters without scrolling', (id: PlantId, meters) => {
    const nodes = plantOf(id).nodes.map((n, i) => ({ ...n, sortOrder: i, path: '/', depth: 0 }));
    const o = layoutOneLine({ siteId: 's', revision: 1, nodes, unassigned: [], retired: [] }, CARD);
    expect(o.meterDeviceIds).toHaveLength(meters);
    // the small plant is the owner's picture: one row of branches, spread over the card
    if (id === 'image') expect(o.size).toBe('l');
    expect(needs(o).w).toBeLessThanOrEqual(CARD.w);
    expect(needs(o).h).toBeLessThanOrEqual(CARD.h);
  });
});

describe('a bus is named after what feeds it, and "Main" only where there is one bus', () => {
  const named = (h: ReturnType<typeof site>) => layoutOneLine(h).groups.map((g) => g.named);
  const renamed = (h: ReturnType<typeof site>, id: string, name: string) => ({
    ...h,
    nodes: h.nodes.map((n) => (n.id === id ? { ...n, name } : n)),
  });

  it('its transformer, else its supply', () => {
    expect(named(site([{ id: 'u', tx: 1 }, { id: 'v' }]))).toEqual(['TX u1', 'v']);
    // solar and generator without a utility, each on a bus of its own
    expect(named(site([solar(), diesel()]))).toEqual(['pv', 'gen']);
    expect(named(site([{ id: 'u' }, { id: 'v' }, solar()]))).toEqual(['u', 'v', 'pv']);
  });

  it('a common bus after the utility, also when solar stands first in Setup', () => {
    const tx = site([solar({ tx: 1, loads: 2 }), { id: 'u', tx: 1 }], 2);
    expect(named(tx)).toEqual(['TX u1', NO_SUPPLY]);
  });

  it('cut as long names are, and the bus is as wide as the title', () => {
    const long = 'Rooftop solar plant of the north and south halls';
    const h = renamed(site([{ id: 'u' }, { id: 'v' }]), 'v', long);
    const g = layoutOneLine(h).groups[1]!;
    expect(g.named).toBe(clip(long, SRC_MAX));
    const title = busTitleText(396, g.named);
    expect(title.endsWith('… bus, 396 V')).toBe(true);
    expect(g.busX2 - g.busX1).toBeGreaterThanOrEqual(nameWidth(title, MEASURES.m.srcFont) - 0.001);
  });
});

/** The owner's picture as the practice plant has it, and the diagram area of a 1366 x 768 window. */
const practice = (id: PlantId) => ({
  siteId: 's',
  revision: 1,
  nodes: plantOf(id).nodes.map((n, i) => ({ ...n, sortOrder: i, path: '/', depth: 0 })),
  unassigned: [],
  retired: [],
});
const SMALL_CARD = { w: 1070, h: 584 };

describe('size M in one row is spread over the card too', () => {
  const columns = (o: OneLineModel, xs: number[]) =>
    xs.forEach((x, i) => expect(Math.abs(x - (o.width * (i + 0.5)) / xs.length)).toBeLessThan(1));

  it('the picture at 1366 x 768: sources and loads spread evenly, the bus over the whole width', () => {
    const o = layoutOneLine(practice('image'), SMALL_CARD);
    expect(o.choice).toEqual({ size: 'm', head: 'stacked', rows: 1 });
    // the generator's name is long: the outer sources move in, evenly about the middle
    const [a, b, c] = o.branches.map((br) => br.cxI);
    expect(Math.abs(b! - o.width / 2)).toBeLessThan(1);
    expect(Math.abs(b! - a! - (c! - b!))).toBeLessThan(1);
    expect(c! - a!).toBeGreaterThan(o.width / 2);
    columns(
      o,
      o.items.map((i) => i.cx),
    );
    const { busX1, busX2 } = o.groups[0]!;
    expect(Math.abs(busX1 - (o.width - busX2))).toBeLessThan(1);
    expect(o.width * Math.min(SMALL_CARD.w / o.width, SMALL_CARD.h / o.height)).toBeGreaterThan(
      SMALL_CARD.w - 2,
    );
    expect(overlaps(o)).toEqual([]);
  });

  it('keeps the spread while the card changes by a scroll bar', () => {
    // 16 more than `SMALL_CARD` is high: at that height the drawing has no height to spare, so its spread is the card
    const card = { w: SMALL_CARD.w, h: SMALL_CARD.h + 16 };
    const first = layoutOneLine(practice('image'), card);
    const near = { w: card.w - 15, h: card.h };
    const o = layoutOneLine(practice('image'), near, first.choice, first.wide);
    expect(o.width * MEASURES.m.zooms[0]!).toBeLessThanOrEqual(near.w);
    expect(o.width).toBe(first.width);
  });

  it('gives up a kept spread that would have to be scrolled', () => {
    const first = layoutOneLine(practice('image'), SMALL_CARD);
    // narrower by less than `SPARE`, so the screen still asks for the width on it, which no longer fits
    const narrow = { w: first.wide - 3, h: SMALL_CARD.h };
    expect(SMALL_CARD.w - narrow.w).toBeLessThanOrEqual(SPARE);
    const o = layoutOneLine(practice('image'), narrow, first.choice, first.wide);
    expect(o.width * MEASURES.m.zooms[0]!).toBeLessThanOrEqual(narrow.w);
    expect(o.width).toBeLessThan(first.width);
  });

  it('leaves wrapped columns and a drawing of several buses as they are', () => {
    for (const h of [practice('30'), twoBranch(2, 4)]) {
      const o = layoutOneLine(h, { w: 1574, h: 910 });
      expect(o.choice.rows > 1 || o.groups.length > 1 || o.beside).toBe(true);
      expect(o.wide).toBe(0);
    }
  });
});

describe('an area name takes the free room beside it', () => {
  const long = 'Refrigeration Compressors';
  /** A utility over one area of one meter, then `beyond` meters. */
  const h = (name: string, beyond = 6) => {
    const t = tree([
      { id: 'site', parent: null, kind: 'site' },
      { id: 'sup', parent: 'site', kind: 'supply', name: 'Utility' },
      { id: 'x', parent: 'sup', kind: 'transformer', name: 'TX' },
      { id: 'inc', parent: 'x', kind: 'meter', total: true },
      { id: 'a', parent: 'x', kind: 'area', name },
      { id: 'm0', parent: 'a', kind: 'meter' },
      ...Array.from({ length: beyond }, (_, i) => ({
        id: `m${i + 1}`,
        parent: 'x',
        kind: 'meter' as const,
      })),
    ]);
    return t;
  };
  const written = (o: OneLineModel) =>
    areaName(
      o.items.find((i) => i.kind === 'group')!,
      MEASURES[o.size],
    );

  // the card of size m is too narrow for size L; its height sets the scale, so the drawing is spread
  it.each([
    ['l', { w: 1574, h: 891 }, long, 6],
    ['m', { w: 990, h: 660 }, 'Compressed Air', 5],
  ] as const)(
    'size %s, spread: the whole name, in front of the next column',
    (size, card, name, beyond) => {
      const o = layoutOneLine(h(name, beyond), card);
      expect(o.size).toBe(size);
      expect(o.wide).toBeGreaterThan(0);
      const n = written(o);
      expect(n.lines.join(' ')).toBe(name);
      const next = itemBoxes(o).plates.find((p) => p.id === 'd-m1')!;
      for (const line of n.lines)
        expect(n.x + nameWidth(line, MEASURES[size].font)).toBeLessThan(next.x0);
    },
  );

  it.each([
    ['1920 x 1080', { w: 1574, h: 891 }],
    ['1366 x 768', SMALL_CARD],
  ])('the demo plant at %s: no area name is cut', (_, card) => {
    const o = layoutOneLine(mockHierarchy(), card);
    for (const it of o.items.filter((i) => i.kind === 'group'))
      expect(areaName(it, MEASURES[o.size]).lines.join(' ')).toBe(it.node.name);
  });

  it('is cut where it would touch the next column, and ends before it', () => {
    const o = layoutOneLine(h('W'.repeat(60)), { w: 1574, h: 891 });
    const [line] = written(o).lines;
    expect(line!.endsWith('…')).toBe(true);
    const n = written(o);
    const next = itemBoxes(o).plates.find((p) => p.id === 'd-m1')!;
    expect(n.x + nameWidth(line!, MEASURES[o.size].font)).toBeLessThan(next.x0);
    // and it uses that room, not only its own column
    const area = o.items.find((i) => i.kind === 'group')!;
    expect(n.x + n.max).toBeGreaterThan(area.x0 + area.w);
  });
});

/* ---------------- the bus title and the ring around a main meter ---------------------------------------- */

/** Half the widest stroke of the ring around a plate (oneline.css: highlight 3, hover and focus 1.6). */
const RING_STROKE = 1.5;

describe('the bus title', () => {
  const plants = [
    ['7', practice('image')],
    ['20', practice('20')],
    ['30', practice('30')],
    ['two transformers', twoBranch(2, 25)],
  ] as const;

  it.each(plants)('plant %s: clear of the main meters, their rings and the bus', (_n, h) => {
    for (const size of ['l', 'm', 's'] as const)
      for (const head of ['stacked', 'beside'] as const)
        for (let rows = 0; rows <= 8; rows += 1) {
          const o = arrangeOneLine(h, { size, head, rows }, 891);
          const at = MEASURES[size];
          const around = at.ring + RING_STROKE;
          const what = `${size} ${head} ${rows}`;
          for (const g of o.groups) {
            // as far as the letters of the font reach, and as wide as they are by estimate
            const x0 = g.busLabel.x;
            const x1 = x0 + nameWidth(busTitleText(396, g.named), at.tagFont);
            const y0 = g.busLabel.y - 0.8 * at.tagFont;
            const y1 = g.busLabel.y + 0.22 * at.tagFont;
            const hit = itemBoxes(o).plates.filter(
              (p) =>
                p.x0 - around < x1 &&
                p.x1 + around > x0 &&
                p.y0 - around < y1 &&
                p.y1 + around > y0,
            );
            expect(hit, what).toEqual([]);
            // half the bus's stroke, which is thicker in size L
            expect(y1, what).toBeLessThanOrEqual(o.busY - (size === 'l' ? 3 : 2));
          }
        }
  });
});
