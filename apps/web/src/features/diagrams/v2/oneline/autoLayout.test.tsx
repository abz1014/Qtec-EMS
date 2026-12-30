import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HierarchyNode, HierarchyResponse } from '@qtech-ems/contracts';
import {
  arrangeOneLine,
  layoutOneLine,
  MEASURES,
  nameWidth,
  SPARE,
  type Card,
  type Choice,
  type DiagramSize,
  type OneLineModel,
} from './layout';
import { breakerNames, supplyKind } from './labels';
import type { MeterBadge, MeterLive } from './model';
import { OneLine } from './OneLine';
import {
  BREAKER,
  EQUIPMENT_EDGE,
  EQUIPMENT_SIZE,
  TRANSFORMER,
  type EquipmentKind,
} from './symbols';
import { flat, tree, twoBranch } from './testTree';

type Spec = Parameters<typeof tree>[0][number];

/** A small seeded generator, so that a failing tree can be drawn again. */
const random = (seed: number) => () =>
  (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const WORDS = ['A', 'Utilities', 'Compressed', 'Air', 'WWWWWWWW', 'Ring', 'Department', 'No. 12'];

/**
 * Every shape: up to three supplies of any kind, each with no or up to three transformers, with and without loads,
 * main and area meters and stored ratings; or no supply at all.
 */
function anyTree(seed: number): HierarchyResponse {
  // neighbouring seeds give nearly the same first draws: spread them over the whole range
  const r = random(Math.imul(seed, 2654435761) >>> 0);
  const pick = (n: number) => Math.floor(r() * n);
  const name = () => Array.from({ length: 1 + pick(5) }, () => WORDS[pick(WORDS.length)]).join(' ');
  const s: Spec[] = [{ id: 'site', parent: null, kind: 'site' }];
  const stored = new Map<string, Partial<HierarchyNode>>();
  let n = 0;
  const fill = (parent: string, depth: number) => {
    const wide = r() < 0.1 ? 14 : 4;
    for (let i = 1 + pick(wide); i > 0; i -= 1) {
      const id = `n${(n += 1)}`;
      if (depth < 3 && r() < 0.3) {
        s.push({ id, parent, kind: 'area', name: name() });
        if (r() < 0.4)
          s.push({ id: `${id}t`, parent: id, kind: 'meter', total: true, name: name() });
        fill(id, depth + 1);
      } else s.push({ id, parent, kind: 'meter', name: name() });
    }
  };
  const main = (parent: string) => {
    if (r() < 0.6) s.push({ id: `i${parent}`, parent, kind: 'meter', total: true, name: name() });
  };
  const supplies = pick(4);
  if (supplies === 0) {
    main('site');
    fill('site', 0);
  }
  // in half of the plants at most one branch has loads, so that both are met often
  const oneLoaded = r() < 0.5;
  let loaded = 0;
  const loads = (parent: string) => {
    if (r() < (oneLoaded && loaded ? 0 : 0.8)) {
      loaded += 1;
      fill(parent, 0);
    }
  };
  for (let u = 0; u < supplies; u += 1) {
    s.push({ id: `u${u}`, parent: 'site', kind: 'supply', name: name() });
    stored.set(`u${u}`, {
      supplyType: (['utility', 'solar', 'generator'] as const)[pick(3)]!,
      ...(r() < 0.5 ? { ratingKv: [0.4, 11, 132][pick(3)]! } : {}),
    });
    const transformers = pick(4);
    if (transformers === 0) {
      main(`u${u}`);
      loads(`u${u}`);
    }
    for (let t = 0; t < transformers; t += 1) {
      s.push({ id: `x${u}${t}`, parent: `u${u}`, kind: 'transformer', name: name() });
      if (r() < 0.6) stored.set(`x${u}${t}`, { ratingKva: [100, 1600, 25000][pick(3)]! });
      main(`x${u}${t}`);
      loads(`x${u}${t}`);
    }
  }
  const out = tree(s);
  // breaker names of 1 to 16 characters, wide ones among them; drawn apart, so that the shapes stay the same
  const q = random(Math.imul(seed, 40503) >>> 0);
  const breakerName = () =>
    Array.from({ length: 1 + Math.floor(q() * 16) }, () => 'WMQ1-il .'[Math.floor(q() * 9)]).join(
      '',
    );
  return {
    ...out,
    nodes: out.nodes.map((node) => ({
      ...node,
      ...stored.get(node.id),
      breakerName: breakerName(),
    })),
  };
}

/**
 * `anyTree` with meters directly under the site, now and then in an area too. Drawn from a generator of its own.
 */
function looseTree(seed: number): HierarchyResponse {
  const h = anyTree(seed);
  const q = random(Math.imul(seed, 69069) >>> 0);
  const pick = (n: number) => Math.floor(q() * n);
  const added: Spec[] = [];
  for (let i = 1 + pick(4); i > 0; i -= 1)
    added.push({ id: `free${i}`, parent: 'site', kind: 'meter', name: WORDS[pick(WORDS.length)]! });
  if (q() < 0.3) {
    added.push({ id: 'yard', parent: 'site', kind: 'area', name: WORDS[pick(WORDS.length)]! });
    for (let i = 1 + pick(3); i > 0; i -= 1)
      added.push({ id: `yard${i}`, parent: 'yard', kind: 'meter', name: 'Air' });
  }
  const nodes = tree(added).nodes.map((n, i) => ({
    ...n,
    sortOrder: h.nodes.length + i,
    breakerName: `F${i + 1}`,
  }));
  return { ...h, nodes: [...h.nodes, ...nodes] };
}

/** Meters under the site stand by themselves only where every supply has a transformer. */
const transformersOnly = (h: HierarchyResponse) => {
  const supplies = h.nodes.filter((n) => n.kind === 'supply');
  return (
    supplies.length > 0 &&
    supplies.every((s) => h.nodes.some((n) => n.parentId === s.id && n.kind === 'transformer'))
  );
};

const NOW = Date.parse('2026-12-29T09:00:00Z');
const alarm = (state: 'active' | 'cleared'): MeterBadge => ({
  priority: 'high',
  letter: 'H',
  count: 1,
  lead: {
    id: 'a',
    priority: 'high',
    message: 'Average current high',
    ruleType: 'threshold',
    tagKey: 'i_avg',
    direction: 'high',
    state,
    acknowledged: false,
    startedAt: '2026-12-29T08:00:00Z',
    lastValue: null,
    peakValue: null,
    threshold: null,
    unit: 'A',
  },
});
/** Meters with words under them: without data, or with an alarm. */
const statuses = (ids: readonly string[]) => ({
  live: new Map<string, MeterLive>(
    ids.map((id, i) => [
      id,
      { online: i % 3 !== 1, lastSeen: '2026-12-29T08:47:00Z', kw: 5, vll: 400, iAvg: 9, pf: 0.9 },
    ]),
  ),
  badges: new Map(
    ids.flatMap((id, i) =>
      i % 3 === 0 ? [[id, alarm(i % 2 ? 'cleared' : 'active')] as const] : [],
    ),
  ),
});

const element = (model: OneLineModel, over: Partial<Parameters<typeof OneLine>[0]> = {}) => (
  <OneLine
    model={model}
    {...statuses(model.meterDeviceIds)}
    tempC={null}
    names={new Map()}
    voltageAlarms={[]}
    now={NOW}
    onOpen={() => undefined}
    {...over}
  />
);

interface Rect {
  id: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}
const rect = (id: string, x: number, y: number, w: number, h: number): Rect => ({
  id,
  x0: x,
  x1: x + w,
  y0: y,
  y1: y + h,
});
const hits = (a: Rect, b: Rect, by = 0.5) =>
  a.x0 < b.x1 - by && b.x0 < a.x1 - by && a.y0 < b.y1 - by && b.y0 < a.y1 - by;

/** `translate(x y)`, the turn and the scale of a symbol's group. */
function placing(g: Element) {
  const t = g.getAttribute('transform')!;
  const [, x, y] = t.match(/translate\(([-\d.]+) ([-\d.]+)\)/)!;
  return {
    x: Number(x),
    y: Number(y),
    k: Number(t.match(/scale\(([\d.]+)\)/)![1]),
    turn: Number(t.match(/rotate\((-?\d+)\)/)?.[1] ?? 0),
  };
}
const centred = (id: string, x: number, y: number, w: number, h: number) =>
  rect(id, x - w / 2, y - h / 2, w, h);

/** What is on the drawing, read from the drawing itself. */
function drawn(svg: SVGSVGElement) {
  const num = (e: Element, k: string) => Number(e.getAttribute(k));
  const all = <T extends Element = Element>(q: string) => [...svg.querySelectorAll<T>(q)];
  const wires: { x0: number; y0: number; x1: number; y1: number; bus: boolean }[] = [];
  for (const p of all('path.dg-w, path.dg-bus')) {
    let x = 0;
    let y = 0;
    for (const [, c, args] of p.getAttribute('d')!.matchAll(/([MHV])([^MHV]+)/g)) {
      const [a, b] = args!.trim().split(/\s+/).map(Number) as [number, number];
      const [nx, ny] = c === 'M' ? [a, b] : c === 'H' ? [a, y] : [x, a];
      if (c !== 'M' && (nx !== x || ny !== y))
        wires.push({
          x0: Math.min(x, nx),
          y0: Math.min(y, ny),
          x1: Math.max(x, nx),
          y1: Math.max(y, ny),
          bus: p.classList.contains('dg-bus'),
        });
      [x, y] = [nx, ny];
    }
  }
  const plates = all('.dg-meter').map((m) => {
    const hit = m.querySelector('.dg-hit')!;
    return rect(
      m.getAttribute('data-device')!,
      num(hit, 'x'),
      num(hit, 'y'),
      num(hit, 'width'),
      num(hit, 'height'),
    );
  });
  const breakers = all('.dg-breaker').map((g, i) => {
    const at = placing(g);
    const [w, h] = at.turn ? [BREAKER.h, BREAKER.w] : [BREAKER.w, BREAKER.h];
    return { ...centred(`breaker ${i}`, at.x, at.y, w * at.k, h * at.k), lying: at.turn !== 0 };
  });
  const transformers = all('.dg-transformer').map((g, i) => {
    const at = placing(g);
    // lying, its circles stand side by side
    const lying = num(g.querySelector('circle')!, 'cx') !== 0;
    const [w, h] = lying ? [TRANSFORMER.h, TRANSFORMER.w] : [TRANSFORMER.w, TRANSFORMER.h];
    return centred(`transformer ${i}`, at.x, at.y, w * at.k, h * at.k);
  });
  const pictures = all('.dg-equipment').map((g, i) => {
    const at = placing(g);
    const kind = g.getAttribute('data-kind') as EquipmentKind;
    const size = EQUIPMENT_SIZE[kind];
    // where a wire leaves the drawing at its right, at half its height
    const edge = at.x + (size.w / 2 + EQUIPMENT_EDGE[kind]) * at.k;
    return { ...rect(`supply ${i}`, at.x, at.y, size.w * at.k, size.h * at.k), edge };
  });
  // the voltage arrow beside a main meter: a box of 26, made smaller about its corner
  const arrows = all('.dg-trend rect').map((e, i) => {
    const k = Number(
      e.parentElement!.getAttribute('transform')?.match(/scale\(([\d.]+)\)/)?.[1] ?? 1,
    );
    return rect(`arrow ${i}`, num(e, 'x'), num(e, 'y'), 26 * k, 26 * k);
  });
  const words: Rect[] = [];
  for (const t of all<SVGTextElement>('text.dg-t')) {
    const font = parseFloat(t.style.fontSize);
    const x = num(t, 'x');
    const anchor = t.getAttribute('text-anchor');
    const spans = [...t.querySelectorAll('tspan')];
    let y = num(t, 'y');
    for (const line of spans.length ? spans : [t]) {
      y += Number(line.getAttribute('dy') ?? 0);
      const text = line.textContent!;
      const w = nameWidth(text, font);
      const at = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
      words.push(rect(`"${text}"`, at, y - font * 0.8, w, font * 1.05));
    }
  }
  return { wires, plates, breakers, transformers, pictures, arrows, words };
}

/** Wires that end in nothing, and whether every symbol hangs on a bus. */
function loose(model: OneLineModel, svg: SVGSVGElement): string[] {
  const { wires, plates, breakers, transformers, pictures } = drawn(svg);
  const things = [...plates, ...breakers, ...transformers, ...pictures];
  const boxes = [
    ...wires.map((w, i) => ({ id: `wire ${i}`, x0: w.x0, x1: w.x1, y0: w.y0, y1: w.y1 })),
    ...things,
  ];
  const touch = (a: Rect, b: Rect) =>
    a.x0 <= b.x1 + 1 && b.x0 <= a.x1 + 1 && a.y0 <= b.y1 + 1 && b.y0 <= a.y1 + 1;
  const root = boxes.map((_, i) => i);
  const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i]!)));
  boxes.forEach((a, i) => {
    boxes.slice(i + 1).forEach((b, j) => {
      // two symbols are joined by a wire, never by standing close
      if (i < wires.length && touch(a, b)) root[find(i)] = find(i + 1 + j);
    });
  });
  const out: string[] = [];
  const parts = new Set(boxes.map((_, i) => find(i))).size;
  // one part per bus; buses that one supply feeds (a transformer each) hang together above
  const feeds: Set<string>[] = [];
  for (const g of model.groups) {
    const ids = new Set(g.branches.map((br) => br.supply?.id ?? br.key));
    for (const other of feeds.filter((f) => [...ids].some((id) => f.has(id)))) {
      other.forEach((id) => ids.add(id));
      feeds.splice(feeds.indexOf(other), 1);
    }
    feeds.push(ids);
  }
  if (parts !== feeds.length) out.push(`${parts} parts, expected ${feeds.length}`);
  // where nothing is drawn above a main meter's breaker, its wire comes from outside the drawing
  const incoming = model.branches
    .filter((b) => b.head.breaker && !b.supply && !b.transformer)
    .map((b) => b.cxI);
  wires.forEach((w, i) => {
    if (w.bus) return;
    for (const [x, y] of [
      [w.x0, w.y0],
      [w.x1, w.y1],
    ] as const) {
      const end = rect('end', x, y, 0, 0);
      if (boxes.some((b, j) => j !== i && touch(end, b))) continue;
      if (y === w.y0 && w.x0 === w.x1 && incoming.some((cx) => Math.abs(cx - x) < 1)) continue;
      out.push(`wire ends in nothing at ${x},${y}`);
    }
  });
  return out;
}

/** Everything that may not be: crossings, loose wires, wires through things, things on things. */
function faults(model: OneLineModel, svg: SVGSVGElement): string[] {
  const { wires, plates, breakers, transformers, pictures, arrows, words } = drawn(svg);
  const out: string[] = loose(model, svg);
  const across = wires.filter((w) => w.y0 === w.y1);
  const down = wires.filter((w) => w.x0 === w.x1);
  for (const a of across)
    for (const d of down)
      if (a.x0 < d.x0 - 0.5 && d.x0 < a.x1 - 0.5 && d.y0 < a.y0 - 0.5 && a.y0 < d.y1 - 0.5)
        out.push(`wires cross at ${d.x0},${a.y0}`);
  // only a main meter and an area's own meter stand on a wire that goes on
  const through = new Set([
    ...model.branches.map((b) => b.incomerDeviceId),
    ...model.items.filter((i) => i.kind === 'group').map((i) => i.node.deviceId),
  ]);
  for (const w of wires) {
    const line: Rect = { id: 'wire', x0: w.x0 - 1, x1: w.x1 + 1, y0: w.y0 - 1, y1: w.y1 + 1 };
    for (const p of plates) {
      const series = through.has(p.id) && w.x0 === w.x1 && Math.abs(w.x0 - (p.x0 + p.x1) / 2) <= 1;
      if (!series && hits(line, p, 1.5)) out.push(`wire ${w.x0},${w.y0} through plate ${p.id}`);
    }
    for (const t of words) if (hits(line, t)) out.push(`wire ${w.x0},${w.y0} through ${t.id}`);
    for (const b of breakers)
      if (hits(line, b) && (b.lying ? w.y0 !== w.y1 : w.x0 !== w.x1))
        out.push(`wire ${w.x0},${w.y0} through ${b.id}`);
    // a wire ends at a symbol's side: it does not run on inside it. A source's picture is reached at the edge of
    // what is drawn at its half height, which is inside its box
    const sides = pictures.map((p) => {
      if (w.y0 !== w.y1 || Math.abs(w.y0 - (p.y0 + p.y1) / 2) > 0.5 || w.x0 < p.x0 || w.x0 > p.x1)
        return p;
      if (Math.abs(w.x0 - p.edge) > 0.5) out.push(`wire ${w.x0},${w.y0} off the edge of ${p.id}`);
      return { ...p, x1: p.edge };
    });
    for (const s of [...breakers, ...transformers, ...sides, ...arrows])
      if (
        Math.min(line.x1, s.x1) - Math.max(line.x0, s.x0) > 1.5 &&
        Math.min(line.y1, s.y1) - Math.max(line.y0, s.y0) > 1.5
      )
        out.push(`wire ${w.x0},${w.y0} inside ${s.id}`);
  }
  const things = [...plates, ...breakers, ...transformers, ...pictures, ...arrows, ...words];
  things.forEach((a, i) => {
    for (const b of things.slice(i + 1)) if (hits(a, b)) out.push(`${a.id} on ${b.id}`);
    if (a.x0 < -0.5 || a.y0 < -0.5 || a.x1 > model.width + 0.5 || a.y1 > model.height + 0.5)
      out.push(`${a.id} outside`);
  });
  for (const w of wires)
    if (w.x0 < -0.5 || w.y0 < -0.5 || w.x1 > model.width + 0.5 || w.y1 > model.height + 0.5)
      out.push(`wire ${w.x0},${w.y0} outside`);
  return out;
}

const svgOf = (root: HTMLElement) => root.querySelector<SVGSVGElement>('.dg-svg > svg')!;
const CARDS: Card[] = [
  { w: 1070, h: 596 },
  { w: 1574, h: 903 },
  { w: 300, h: 540 },
  { w: 2400, h: 1200 },
];

/**
 * The 300 random trees, in blocks that are tests of their own and with a macrotask between two trees: in one unbroken
 * loop the worker cannot answer the runner, and the run ends in "Timeout calling onTaskUpdate".
 */
const TREES = 300;
const BLOCK = 25;
const BLOCKS = Array.from({ length: TREES / BLOCK }, (_, i) => [i * BLOCK + 1, (i + 1) * BLOCK]);
const breathe = () => new Promise((done) => setTimeout(done, 0));

// also between the tests, which compute without a pause while the runner's own messages wait
afterEach(breathe);

describe('the drawing of any tree on any card', () => {
  const seen = {
    wrapped: 0,
    beside: 0,
    sharedBus: 0,
    severalBuses: 0,
    severalLoaded: 0,
    noTransformer: 0,
    noLoads: 0,
  };
  const sizes: Record<DiagramSize, number> = { l: 0, m: 0, s: 0 };
  /** Sources' pictures checked against everything else, by where they stand. */
  const pictured = { above: 0, inLine: 0 };
  const tags = { whole: 0, cut: 0, none: 0 };
  const visited = new Set<number>();
  /** Draws one plant and checks the drawing; nothing where the plant is empty. */
  const check = (seed: number, h: HierarchyResponse, bad: string[], tally: typeof tags) => {
    const model = layoutOneLine(h, CARDS[seed % CARDS.length]!);
    if (model.empty) return null;
    const { container, unmount } = render(element(model));
    const found = faults(model, svgOf(container));
    if (found.length)
      bad.push(`seed ${seed} ${model.size} ${model.width}x${model.height}: ${found.join('; ')}`);
    expect(container.querySelectorAll('.dg-meter')).toHaveLength(model.meterDeviceIds.length);
    // a tag is the whole name or its start with "…"; the breaker itself always says the whole name
    const names = breakerNames(model);
    const said = [...svgOf(container).querySelectorAll('.dg-breaker')].map((b) => {
      const tag = b.nextElementSibling;
      const label = b.getAttribute('aria-label')!.replace(': position not monitored', '');
      const text = tag?.classList.contains('dg-tag') ? tag.textContent! : '';
      if (!text) tally.none += 1;
      else if (text === label) tally.whole += 1;
      else {
        expect(text.endsWith('…') && label.startsWith(text.slice(0, -1)), text).toBe(true);
        tally.cut += 1;
      }
      return label;
    });
    expect(said.filter((n) => n !== 'Breaker').sort()).toEqual([...names.values()].sort());
    unmount();
    return model;
  };
  const count = (seed: number, bad: string[]) => {
    const h = anyTree(seed);
    const model = check(seed, h, bad, tags);
    if (!model) return;
    const supplies = h.nodes.filter((n) => n.kind === 'supply').length;
    sizes[model.size] += 1;
    const pictures = model.branches.filter((b) => b.head.picture).length;
    pictured[model.beside ? 'inLine' : 'above'] += pictures;
    seen.wrapped += model.wires.length ? 1 : 0;
    seen.beside += model.beside ? 1 : 0;
    seen.sharedBus += supplies > 1 && model.groups.length === 1 ? 1 : 0;
    seen.severalBuses += supplies > 1 && model.groups.length > 1 ? 1 : 0;
    // the loads of two branches or more hanging from one bus
    seen.severalLoaded += model.groups.some(
      (g) => g.branches.filter((b) => b.items.length).length > 1,
    )
      ? 1
      : 0;
    seen.noTransformer += model.branches.some((b) => b.supply && !b.transformer) ? 1 : 0;
    seen.noLoads += supplies > 1 && model.items.length === 0 ? 1 : 0;
  };

  it.each(BLOCKS)(
    'has no crossing or loose wires and nothing on anything else, in random trees %i to %i',
    async (from, to) => {
      const bad: string[] = [];
      for (let seed = from!; seed <= to!; seed += 1) {
        count(seed, bad);
        visited.add(seed);
        await breathe();
      }
      expect(bad).toEqual([]);
    },
  );

  it('met every shape, size and kind of tag in all 300 random trees', () => {
    expect(visited.size).toBe(TREES);
    for (const [how, count] of Object.entries(tags)) expect(count, how).toBeGreaterThan(0);
    expect(seen.wrapped).toBeGreaterThan(50);
    for (const [where, count] of Object.entries(pictured)) expect(count, where).toBeGreaterThan(0);
    for (const [shape, count] of Object.entries(seen)) expect(count, shape).toBeGreaterThan(0);
    for (const [size, count] of Object.entries(sizes)) expect(count, size).toBeGreaterThan(0);
  });

  // the 300 have no meter directly under the site beside supplies
  const LOOSE: number[] = [];
  for (let seed = 1001; LOOSE.length < 100; seed += 1)
    if (transformersOnly(anyTree(seed))) LOOSE.push(seed);
  const loose = { besideCommon: 0, besideUtilities: 0, joined: 0 };
  const looseTags = { whole: 0, cut: 0, none: 0 };
  const looseVisited = new Set<number>();

  it.each(BLOCKS.slice(0, LOOSE.length / BLOCK))(
    'has no fault with meters under the site beside supplies, in random trees %i to %i of those',
    async (from, to) => {
      const bad: string[] = [];
      for (const seed of LOOSE.slice(from! - 1, to!)) {
        const model = check(seed, looseTree(seed), bad, looseTags)!;
        const alone = model.groups.some((g) => g.branches.every((b) => !b.supply));
        const utilities = model.groups.filter((g) =>
          g.branches.some((b) => b.supply && supplyKind(b.supply) === 'utility'),
        );
        const common = model.groups.some((g) => g.branches.filter((b) => b.supply).length > 1);
        loose.besideCommon += alone && common ? 1 : 0;
        loose.besideUtilities += alone && utilities.length > 1 ? 1 : 0;
        loose.joined += model.groups.some(
          (g) => g.branches.some((b) => b.supply) && g.branches.some((b) => !b.supply),
        )
          ? 1
          : 0;
        looseVisited.add(seed);
        await breathe();
      }
      expect(bad).toEqual([]);
    },
  );

  it('met every way the meters under the site can stand, in all 100 of those', () => {
    expect(looseVisited.size).toBe(100);
    for (const [how, n] of Object.entries(loose)) expect(n, how).toBeGreaterThan(0);
  });

  it('never draws under size S or a zoom of 100 %', () => {
    const model = layoutOneLine(twoBranch(3, 40), { w: 300, h: 300 });
    expect(model.size).toBe('s');
    expect(MEASURES.s.zooms[0]).toBe(1);
    expect(MEASURES.m.zooms[0]).toBe(1);
  });
});

/** One supply, transformer and main meter, and areas of the given sizes. */
function plant(...sizes: number[]): HierarchyResponse {
  const s: Spec[] = [
    { id: 'site', parent: null, kind: 'site' },
    { id: 'sup', parent: 'site', kind: 'supply', name: 'Utility' },
    { id: 'x', parent: 'sup', kind: 'transformer', name: 'Transformer' },
    { id: 'inc', parent: 'x', kind: 'meter', total: true },
  ];
  sizes.forEach((n, a) => {
    s.push({ id: `a${a}`, parent: 'x', kind: 'area', name: `Area ${a}` });
    for (let i = 0; i < n; i += 1) s.push({ id: `m${a}-${i}`, parent: `a${a}`, kind: 'meter' });
  });
  return tree(s);
}

const of = (size: 'm' | 's', rows = 1, head: Choice['head'] = 'stacked') => ({ size, head, rows });
const need = (h: HierarchyResponse, c: Choice) => {
  const o = arrangeOneLine(h, c);
  return { w: o.width, h: o.height };
};

describe('the choice of size, head and columns', () => {
  const small = plant(3, 2);

  it('takes M where the whole tree fits, else S, and wraps nothing that fits in one line', () => {
    const m = need(small, of('m'));
    expect(layoutOneLine(small, m).choice).toEqual(of('m'));
    // one meter in each area: no rows to wrap, so where S just fits no M does
    const thin = plant(1, 1);
    const s = need(thin, of('s'));
    for (const head of ['stacked', 'beside'] as const) {
      const bigger = need(thin, of('m', 1, head));
      expect(bigger.w > s.w || bigger.h > s.h, head).toBe(true);
    }
    expect(layoutOneLine(thin, s).choice).toEqual(of('s'));
    // M comes first, also with its head in a line and wrapped, where only that fits
    const tight = layoutOneLine(small, need(small, of('s')));
    expect(tight.size).toBe('m');
    expect(tight.beside).toBe(true);
  });

  it('wraps into as few meters below each other as fit', () => {
    const h = plant(8, 8);
    const three = need(h, of('m', 3));
    const model = layoutOneLine(h, { w: three.w, h: 2000 });
    expect(model.choice).toEqual(of('m', 3));
    expect(model.width).toBeLessThanOrEqual(three.w);
  });

  it('moves the utility and the transformer beside the main meter when only that fits', () => {
    const beside = need(small, of('m', 1, 'beside'));
    expect(beside.h).toBeLessThan(need(small, of('m')).h);
    const model = layoutOneLine(small, beside);
    expect(model.choice).toEqual(of('m', 1, 'beside'));
    expect(model.beside).toBe(true);
  });

  it('keeps the head stacked with two transformers', () => {
    expect(layoutOneLine(twoBranch(2, 2), { w: 400, h: 200 }).beside).toBe(false);
  });

  it('where nothing fits, takes S with the least scrolling', () => {
    const h = plant(9, 7, 6, 5, 2);
    const card = { w: 1070, h: 596 };
    const scroll = (o: OneLineModel) =>
      Math.max(0, o.width - card.w) + Math.max(0, o.height - card.h);
    const model = layoutOneLine(h, card);
    expect(model.size).toBe('s');
    expect(scroll(model)).toBeGreaterThan(0);
    for (const rows of [0, 1, 2, 3, 4, 5, 9])
      for (const head of ['stacked', 'beside'] as const)
        expect(scroll(model)).toBeLessThanOrEqual(
          scroll(arrangeOneLine(h, of('s', rows, head), card.h)),
        );
  });

  it('changes to a better one only with room to spare, and leaves one only when it no longer fits', () => {
    const m = need(small, of('m'));
    const under = { w: m.w - 1, h: m.h - 1 };
    const first = layoutOneLine(small, under);
    expect(first.choice).not.toEqual(of('m'));
    const barely = { w: m.w + SPARE - 1, h: m.h + SPARE - 1 };
    expect(layoutOneLine(small, barely, first.choice).choice).toEqual(first.choice);
    expect(layoutOneLine(small, barely).choice).toEqual(of('m'));
    const roomy = { w: m.w + SPARE, h: m.h + SPARE };
    expect(layoutOneLine(small, roomy, first.choice).choice).toEqual(of('m'));
    expect(layoutOneLine(small, m, of('m')).choice).toEqual(of('m'));
    expect(layoutOneLine(small, under, of('m')).choice).not.toEqual(of('m'));
  });

  const steadied = new Set<number>();

  it.each(BLOCKS)(
    'is steady while a card is changed by up to 10 px back and forth, in random trees %i to %i',
    async (from, to) => {
      for (let seed = from!; seed <= to!; seed += 1) {
        const h = anyTree(seed);
        const r = random(seed + 1000);
        const base = { w: 300 + Math.floor(r() * 1600), h: 300 + Math.floor(r() * 700) };
        const d = 1 + Math.floor(r() * 10);
        let previous: Choice | null = null;
        const go = (w: number, height: number) => {
          previous = layoutOneLine(h, { w, h: height }, previous).choice;
          return JSON.stringify(previous);
        };
        // a scroll bar is no input (the card's outer size is), so only the size moves
        const round = () => [
          go(base.w, base.h),
          go(base.w - d, base.h),
          go(base.w, base.h - d),
          go(base.w + d, base.h + d),
          go(base.w, base.h),
        ];
        const first = round();
        const second = round();
        const third = round();
        expect(third, `seed ${seed} ${JSON.stringify(first)}`).toEqual(second);
        steadied.add(seed);
        await breathe();
      }
    },
  );

  it('was steady in all 300 random trees', () => {
    expect(steadied.size).toBe(TREES);
  });
});

describe('wrapped columns', () => {
  const h = plant(7, 2);
  const card = { w: 700, h: 2000 };
  const model = layoutOneLine(h, card);

  it('fills its columns downwards and evenly', () => {
    const items = model.items.filter((i) => i.kind === 'leaf' && i.node.id.startsWith('m0-'));
    const columns = new Map<number, string[]>();
    for (const it of items) columns.set(it.cx, [...(columns.get(it.cx) ?? []), it.node.id]);
    const sizes = [...columns.values()].map((c) => c.length);
    expect(columns.size).toBeGreaterThan(1);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    expect([...columns.keys()]).toEqual([...columns.keys()].sort((a, b) => a - b));
  });

  it('has the tab stops in the order of the columns: main meter, then area by area', () => {
    const { container } = render(element(model));
    const stops = [...container.querySelectorAll('.dg-hit')].map((e) =>
      e.closest('.dg-meter')!.getAttribute('data-device')!,
    );
    expect(stops[0]).toBe('d-inc');
    const leaves = model.items
      .filter((i) => i.kind === 'leaf')
      .sort(
        (a, b) =>
          a.node.id.split('-')[0]!.localeCompare(b.node.id.split('-')[0]!) ||
          a.cx - b.cx ||
          a.y0 - b.y0,
      );
    expect(stops.slice(1)).toEqual(leaves.map((i) => i.node.deviceId));
  });

  it('writes the voltage of an area on its vertical bus too', () => {
    const { container } = render(element(model, { badges: new Map() }));
    const wire = model.wires.find((w) => w.owner === 'a0')!;
    expect(
      container.querySelector('[data-testid="dg-gv-a0"] .dg-over')!.getAttribute('d'),
    ).toContain(wire.d);
  });
});

describe('the drawing follows the card, and nothing live', () => {
  let size = { w: 0, h: 0 };
  let navHeight = 0;
  let resize = () => undefined as void;
  const stub = () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains('dg-area') ? size.w + 4 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.classList.contains('dg-nav')) return navHeight;
      // the navigator in its own row takes its height from the diagram
      const own = document.querySelector('.dg-nav.flow') ? navHeight + 2 : 0;
      return this.classList.contains('dg-area') ? size.h + 4 - own : 0;
    });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          resize = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
  };
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    navHeight = 0;
  });
  const h = plant(6, 5);
  const view = (c: HTMLElement) => svgOf(c).getAttribute('viewBox');
  const expected = (card: Card) => {
    const o = layoutOneLine(h, card);
    return `0 0 ${o.width} ${o.height}`;
  };
  const to = (w: number, height: number) => {
    size = { w, h: height };
    act(() => resize());
  };

  it('draws for the card, again when it changes, and not for values or alarms', () => {
    stub();
    size = { w: 1574, h: 903 };
    const given = layoutOneLine(h);
    const { container, rerender } = render(element(given));
    expect(view(container)).toBe(expected(size));
    rerender(element(given, { badges: new Map(), live: new Map() }));
    expect(view(container)).toBe(expected(size));
    to(700, 500);
    expect(view(container)).toBe(expected({ w: 700, h: 500 }));
    expect(svgOf(container).getAttribute('data-plate')).toBe('s');
  });

  it('keeps size and columns under a chosen zoom, until "Fit"', () => {
    stub();
    size = { w: 1574, h: 903 };
    const { container } = render(element(layoutOneLine(h)));
    const before = view(container);
    fireEvent.click(screen.getByRole('button', { name: '100%' }));
    to(700, 500);
    expect(view(container)).toBe(before);
    fireEvent.click(screen.getByRole('button', { name: 'Fit' }));
    expect(view(container)).not.toBe(before);
    expect(view(container)).toBe(expected({ w: 700, h: 500 }));
  });

  it('is not changed by the voltage alarm box taking a row of its own', () => {
    stub();
    navHeight = 90;
    const whole = need(h, of('m'));
    size = { w: whole.w, h: whole.h };
    const { container } = render(element(layoutOneLine(h)));
    const before = view(container);
    act(() => {
      screen.getByTestId('dg-nav').classList.add('flow');
      resize();
    });
    expect(view(container)).toBe(before);
  });

  it('starts a plant without supply or main meter at its bus', () => {
    const model = layoutOneLine(flat(3));
    const { container } = render(element(model));
    // the strip under the drawing has a breaker of its own: the key
    expect(svgOf(container).querySelectorAll('.dg-breaker')).toHaveLength(3);
  });
});
