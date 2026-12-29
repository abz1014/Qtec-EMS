import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import {
  arrangeOneLine,
  layoutOneLine,
  MEASURES,
  nameWidth,
  SPARE,
  type Card,
  type Choice,
  type OneLineModel,
} from './layout';
import type { MeterBadge, MeterLive } from './model';
import { OneLine } from './OneLine';
import { flat, tree, twoBranch } from './testTree';

type Spec = Parameters<typeof tree>[0][number];

/** A small seeded generator, so that a failing tree can be drawn again. */
const random = (seed: number) => () =>
  (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const WORDS = ['A', 'Utilities', 'Compressed', 'Air', 'WWWWWWWW', 'Ring', 'Department', 'No. 12'];

/** Every shape: no, one or two supplies, up to three transformers, with and without main and area meters. */
function anyTree(seed: number): HierarchyResponse {
  const r = random(seed);
  const pick = (n: number) => Math.floor(r() * n);
  const name = () => Array.from({ length: 1 + pick(5) }, () => WORDS[pick(WORDS.length)]).join(' ');
  const s: Spec[] = [{ id: 'site', parent: null, kind: 'site' }];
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
  const supplies = pick(3);
  if (supplies === 0) {
    main('site');
    fill('site', 0);
  }
  for (let u = 0; u < supplies; u += 1) {
    s.push({ id: `u${u}`, parent: 'site', kind: 'supply', name: name() });
    const transformers = 1 + pick(3);
    for (let t = 0; t < transformers; t += 1) {
      s.push({ id: `x${u}${t}`, parent: `u${u}`, kind: 'transformer', name: name() });
      main(`x${u}${t}`);
      if (r() < 0.9) fill(`x${u}${t}`, 0);
    }
  }
  return tree(s);
}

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

/** What is on the drawing, read from the drawing itself. */
function drawn(svg: SVGSVGElement) {
  const num = (e: Element, k: string) => Number(e.getAttribute(k));
  const all = <T extends Element = Element>(q: string) => [...svg.querySelectorAll<T>(q)];
  const wires: { x0: number; y0: number; x1: number; y1: number }[] = [];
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
    const [, cx, cy, turn, k] = g
      .getAttribute('transform')!
      .match(/translate\(([\d.]+) ([\d.]+)\) rotate\((-?\d+)\) scale\(([\d.]+)\)/)!;
    const [w, h] = turn === '0' ? [14, 22] : [22, 14];
    const s = Number(k);
    return {
      ...rect(`breaker ${i}`, Number(cx) - (w * s) / 2, Number(cy) - (h * s) / 2, w * s, h * s),
      lying: turn !== '0',
    };
  });
  // a transformer is two circles that lie over each other: one thing
  const circles = all('circle')
    .filter((c) => num(c, 'r') > 3 && !c.closest('.dg-meter, .dg-breaker'))
    .map((c, i) =>
      rect(
        `circle ${i}`,
        num(c, 'cx') - num(c, 'r'),
        num(c, 'cy') - num(c, 'r'),
        2 * num(c, 'r'),
        2 * num(c, 'r'),
      ),
    );
  const transformers = circles
    .filter((_, i) => i % 2 === 0)
    .map((a, i) => {
      const b = circles[2 * i + 1]!;
      return {
        id: `transformer ${i}`,
        x0: Math.min(a.x0, b.x0),
        x1: Math.max(a.x1, b.x1),
        y0: Math.min(a.y0, b.y0),
        y1: Math.max(a.y1, b.y1),
      };
    });
  const symbols: Rect[] = [
    ...transformers,
    ...all('svg[x]')
      .filter((e) => !e.closest('.dg-meter'))
      .map((e, i) =>
        rect(`supply ${i}`, num(e, 'x'), num(e, 'y'), num(e, 'width'), num(e, 'height')),
      ),
  ];
  const words: Rect[] = [];
  for (const t of all<SVGTextElement>('text.dg-t')) {
    const font = parseFloat(t.style.fontSize);
    const x = num(t, 'x');
    const spans = [...t.querySelectorAll('tspan')];
    let y = num(t, 'y');
    for (const line of spans.length ? spans : [t]) {
      y += Number(line.getAttribute('dy') ?? 0);
      const text = line.textContent!;
      const w = nameWidth(text, font);
      const at = t.getAttribute('text-anchor') === 'middle' ? x - w / 2 : x;
      words.push(rect(`"${text}"`, at, y - font * 0.8, w, font * 1.05));
    }
  }
  return { wires, plates, breakers, symbols, words };
}

/** Everything that may not be: crossings, wires through things, things on things. */
function faults(model: OneLineModel, svg: SVGSVGElement): string[] {
  const { wires, plates, breakers, symbols, words } = drawn(svg);
  const out: string[] = [];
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
  }
  const things = [...plates, ...breakers, ...symbols, ...words];
  things.forEach((a, i) => {
    for (const b of things.slice(i + 1)) if (hits(a, b)) out.push(`${a.id} on ${b.id}`);
    if (a.x0 < -0.5 || a.y0 < -0.5 || a.x1 > model.width + 0.5 || a.y1 > model.height + 0.5)
      out.push(`${a.id} outside`);
  });
  return out;
}

const svgOf = (root: HTMLElement) => root.querySelector<SVGSVGElement>('.dg-svg > svg')!;
const CARDS: Card[] = [
  { w: 1070, h: 596 },
  { w: 1574, h: 903 },
  { w: 300, h: 540 },
];

describe('the drawing of any tree on any card', () => {
  it('has no crossing wires and nothing on anything else, in 300 random trees', () => {
    let wrapped = 0;
    let beside = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const h = anyTree(seed);
      const model = layoutOneLine(h, CARDS[seed % CARDS.length]!);
      if (model.empty) continue;
      wrapped += model.wires.length ? 1 : 0;
      beside += model.beside ? 1 : 0;
      const { container, unmount } = render(element(model));
      expect(faults(model, svgOf(container)), `seed ${seed}`).toEqual([]);
      expect(container.querySelectorAll('.dg-meter')).toHaveLength(model.meterDeviceIds.length);
      unmount();
    }
    expect(wrapped).toBeGreaterThan(50);
    expect(beside).toBeGreaterThan(0);
  }, 120_000);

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
    const s = need(small, of('s'));
    expect(layoutOneLine(small, s).choice).toEqual(of('s'));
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

  it('is steady while a card is changed by up to 10 px back and forth, in random trees', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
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
    }
  }, 120_000);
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
    expect(container.querySelectorAll('.dg-breaker')).toHaveLength(3);
  });
});
