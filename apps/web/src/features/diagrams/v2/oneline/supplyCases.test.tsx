import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import { layoutOneLine, type OneLineModel } from './layout';
import type { LiveMap, MeterBadge, MeterLive } from './model';
import { OneLine } from './OneLine';
import { tree } from './testTree';

/**
 * Every combination of supplies, transformers, loads, loose meters and main meter states, against what the owner's
 * rules say. The expectation is worked out here from the description of the plant: no helper of the diagram.
 */

type Type = 'utility' | 'solar' | 'generator';
type Spec = Parameters<typeof tree>[0][number];
const STATES = ['none', 'retired', '396 V', '0 V', '3 V', 'lost', 'never'] as const;
type State = (typeof STATES)[number];

interface Source {
  id: string;
  type: Type;
  /** transformers under it; 0 = the meters stand directly under the supply */
  transformers: number;
}
const src = (id: string, type: Type, transformers: number): Source => ({ id, type, transformers });

const PLANTS: [string, Type[]][] = [
  ['utility', ['utility']],
  ['utility+solar', ['utility', 'solar']],
  ['utility+generator', ['utility', 'generator']],
  ['utility+solar+generator', ['utility', 'solar', 'generator']],
  ['two utilities', ['utility', 'utility']],
  ['two utilities+solar', ['utility', 'utility', 'solar']],
  ['solar+generator', ['solar', 'generator']],
  ['solar listed before utility', ['solar', 'utility']],
];

interface Shape {
  name: string;
  sources: Source[];
  loads: boolean;
  loose: boolean;
}

const SHAPES: Shape[] = [
  ...PLANTS.flatMap(([plant, types]) =>
    [0, 1].map((t) => ({
      name: `${plant}${t ? ', with transformers' : ''}`,
      sources: types.map((type, i) => src(`s${i}`, type, t)),
    })),
  ),
  { name: 'utility over two transformers', sources: [src('s0', 'utility', 2)] },
].flatMap((p) =>
  [false, true].flatMap((loads) =>
    [false, true].map((loose) => ({
      ...p,
      name: `${p.name}${loads ? ', loads' : ''}${loose ? ', loose meter' : ''}`,
      loads,
      loose,
    })),
  ),
);

/** One source line: what the drawing calls a branch. */
interface Line {
  key: string;
  source: Source | null;
  /** device id of its main meter's place */
  main: string;
  /** readings of the meters that hang from it */
  loads: { device: string; kw: number; v: number }[];
}

/** The plant's source lines, with the powers told apart: every sum names its meters. */
function linesOf({ sources, loads, loose }: Shape): Line[] {
  let n = 0;
  const lines: Line[] = sources.flatMap((s) =>
    Array.from({ length: Math.max(1, s.transformers) }, (_, t) => {
      const i = (n += 1) - 1;
      const at = s.transformers ? `${s.id}t${t}` : s.id;
      return {
        key: s.transformers ? `${s.id}/${at}` : s.id,
        source: s,
        main: `d-${at}m`,
        loads: loads ? [{ device: `d-${at}l`, kw: 10 * 2 ** i, v: 380 }] : [],
      };
    }),
  );
  if (loose) {
    const meter = { device: 'd-free', kw: 1, v: 370 };
    // under the first supply without a transformer, else on a line of their own
    const host = lines.find((l) => !l.source!.transformers);
    if (host) host.loads.push(meter);
    else lines.push({ key: 'site', source: null, main: '', loads: [meter] });
  }
  return lines;
}

/** Which lines share a bus (owner): one utility line takes solar and generator; else every source has its own. */
function busesOf(lines: Line[]): Line[][] {
  const sources = lines.filter((l) => l.source);
  const loose = lines.find((l) => !l.source);
  const one = sources.filter((l) => l.source!.type === 'utility').length === 1;
  const buses = one ? [sources] : sources.map((l) => [l]);
  if (!loose) return buses;
  return buses.length === 1 && buses[0]!.every((l) => !l.loads.length)
    ? [[...buses[0]!, loose]]
    : [...buses, [loose]];
}

function build(shape: Shape, lines: Line[], states: State[]): HierarchyResponse {
  const specs: Spec[] = [{ id: 'site', parent: null, kind: 'site' }];
  for (const s of shape.sources) {
    specs.push({ id: s.id, parent: 'site', kind: 'supply' });
    for (let t = 0; t < s.transformers; t += 1)
      specs.push({ id: `${s.id}t${t}`, parent: s.id, kind: 'transformer' });
  }
  lines
    .filter((l) => l.source)
    .forEach((l, i) => {
      const at = l.main.slice(2, -1);
      if (states[i] !== 'none')
        specs.push({
          id: `${at}m`,
          parent: at,
          kind: 'meter',
          total: true,
          retired: states[i] === 'retired',
        });
      if (shape.loads) specs.push({ id: `${at}l`, parent: at, kind: 'meter' });
    });
  if (shape.loose) specs.push({ id: 'free', parent: 'site', kind: 'meter' });
  const h = tree(specs);
  const types = new Map(shape.sources.map((s) => [s.id, s.type]));
  return {
    ...h,
    nodes: h.nodes.map((n) => (types.has(n.id) ? { ...n, supplyType: types.get(n.id)! } : n)),
  };
}

const reading = (online: boolean, kw: number, vll: number): MeterLive => ({
  online,
  lastSeen: null,
  kw,
  vll,
  iAvg: 1,
  pf: null,
});

/** The reading of a main meter in a state; a lost one still carries old figures, which must never show. */
function mainLive(state: State, i: number): MeterLive | null {
  const kw = 100 * 2 ** i;
  if (state === '396 V') return reading(true, kw, 396);
  if (state === '0 V') return reading(true, kw, 0);
  if (state === '3 V') return reading(true, kw, 3);
  if (state === 'lost') return reading(false, 7777, 396);
  return null;
}

const drawnMain = (state: State) => state !== 'none' && state !== 'retired';
const one = (v: number) =>
  v.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const kwText = (values: number[]) =>
  values.length ? `${one(values.reduce((a, b) => a + b, 0))} kW` : '—';
const volts = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const said = (values: number[]) =>
  `Bus voltage: avg of ${values.length} ${values.length === 1 ? 'meter' : 'meters'}: ${one(volts(values))} V`;

/** What one bus has to say: the voltage in its title, and its hover text. */
function expectedBus(bus: Line[], state: Map<Line, State>, live: LiveMap) {
  const figure = (values: number[], hover: string) => ({
    volts: values.length ? String(Math.round(volts(values))) : '—',
    hover,
  });
  const mains = bus.filter((l) => l.source && drawnMain(state.get(l)!));
  if (!mains.length) {
    // no main meter on it: the feeders, with their sum
    const loads = bus.flatMap((l) => l.loads);
    const v = loads.map((l) => l.v);
    const sum = ` · Sum: ${kwText(loads.map((l) => l.kw))}`;
    return figure(v, `${v.length ? said(v) : 'Bus voltage: no meter online'}${sum}`);
  }
  const read = mains.map((l) => live.get(l.main)).filter((m) => m?.online);
  const showing = read.map((m) => m!.vll!).filter((v) => v !== 0);
  if (showing.length) return figure(showing, said(showing));
  const dead = bus.filter((l) => l.source).length === mains.length && read.length === mains.length;
  if (dead)
    return figure(
      read.map(() => 0),
      said(read.map(() => 0)),
    );
  return figure([], read.length ? 'Bus voltage: not known' : 'Bus voltage: no meter online');
}

/** The hover total of a supply; null = it cannot be said. */
function expectedTotal(s: Source, buses: Line[][], state: Map<Line, State>, live: LiveMap) {
  const kw: number[] = [];
  for (const bus of buses)
    for (const line of bus.filter((l) => l.source === s)) {
      if (drawnMain(state.get(line)!)) {
        const m = live.get(line.main);
        if (m?.online) kw.push(m.kw!);
        continue;
      }
      // without its own meter a line says what hangs from it only where no other source stands on the bus
      if (bus.filter((l) => l.source).length > 1) return '—';
      // Setup does not say that solar or a generator feeds the loose meters
      if (s.type !== 'utility' && line.loads.some((l) => l.device === 'd-free')) return '—';
      kw.push(...line.loads.map((l) => l.kw));
    }
  return kwText(kw);
}

function diagram(model: OneLineModel, live: LiveMap, screenStale: boolean) {
  return (
    <OneLine
      model={model}
      live={live}
      badges={new Map<string, MeterBadge>()}
      tempC={null}
      names={new Map()}
      voltageAlarms={[]}
      now={0}
      onOpen={() => undefined}
      screenStale={screenStale}
    />
  );
}

/** Every list of `n` states. */
const lists = (n: number): State[][] =>
  n === 0 ? [[]] : lists(n - 1).flatMap((rest) => STATES.map((s) => [s, ...rest]));

/**
 * The states of three main meters, not all 343 of them (time): for every state a of the first and b of the second,
 * the third is state number (a + b + 4) mod 7, so every pair of states of every two lines occurs; and all three in
 * one same state, for each state.
 */
const THREE: State[][] = [
  ...STATES.flatMap((a, i) => STATES.map((b, j) => [a, b, STATES[(i + j + 4) % STATES.length]!])),
  ...STATES.map((s) => [s, s, s]),
].filter((t, i, all) => all.findIndex((o) => o.join() === t.join()) === i);

/** The main meter states a plant is tried in: every one with one or two source lines, `THREE` with three. */
const casesFor = (n: number) => {
  if (n > 3) throw new Error('no selection for more than three source lines');
  return n === 3 ? THREE : lists(n);
};

const sourceLines = (shape: Shape) => linesOf(shape).filter((l) => l.source);
const TOTAL = SHAPES.reduce((n, s) => n + casesFor(sourceLines(s).length).length, 0);
const breathe = () => new Promise((done) => setTimeout(done, 0));
/** Cases between two pauses: a pause costs more than a case. */
const PAUSE = 10;

describe('supplies, main meters and loads in every combination', () => {
  let ran = 0;

  it.each(SHAPES.map((shape) => [shape.name, shape] as const))('%s', async (_name, shape) => {
    const lines = linesOf(shape);
    const sources = lines.filter((l) => l.source);
    const buses = busesOf(lines);
    const bad: string[] = [];
    /** One drawing for each set of main meters in the plant; the states only change its readings. */
    const made = new Map<
      string,
      { model: OneLineModel; view: ReturnType<typeof render>; parts: Map<string, Element> }
    >();
    for (const states of casesFor(sources.length)) {
      const state = new Map(sources.map((l, i) => [l, states[i]!]));
      const live = new Map<string, MeterLive>(
        lines.flatMap((l) => l.loads).map((l) => [l.device, reading(true, l.kw, l.v)]),
      );
      sources.forEach((l, i) => {
        const m = mainLive(states[i]!, i);
        if (m) live.set(l.main, m);
      });
      const shapeKey = states.map((s) => (drawnMain(s) ? 'main' : s)).join();
      let drawing = made.get(shapeKey);
      if (!drawing) {
        const model = layoutOneLine(build(shape, lines, states));
        const view = render(diagram(model, live, false));
        // looked up once: a search of the drawing costs more than everything else in a case
        const parts = new Map(
          [...view.container.querySelectorAll('[data-testid]')].map((e) => [
            e.getAttribute('data-testid')!,
            e,
          ]),
        );
        drawing = { model, view, parts };
        made.set(shapeKey, drawing);
      } else drawing.view.rerender(diagram(drawing.model, live, false));
      const { model, view, parts } = drawing;
      const at = view.container;
      const hover = (id: string) => {
        const part = parts.get(id);
        return [...(part?.children ?? [])].find((c) => c.tagName === 'title')?.textContent ?? null;
      };
      const fault = (what: string, got: unknown, want: unknown) => {
        if (got !== want)
          bad.push(`${states.join(' | ')}: ${what}: ${String(got)}, expected ${String(want)}`);
      };
      const groups = buses.map((bus) =>
        model.groups.find((g) => g.branches.some((b) => b.key === bus[0]!.key)),
      );
      fault('buses', model.groups.length, buses.length);
      const nameOf = (key: string) => parts.get(`dg-bus-${key}`)!.nextElementSibling!.textContent!;

      buses.forEach((bus, i) => {
        const g = groups[i]!;
        fault(
          'lines on the bus',
          g.branches.map((b) => b.key).join(),
          bus.map((l) => l.key).join(),
        );
        const want = expectedBus(bus, state, live);
        const name = nameOf(g.key);
        const title = hover(`dg-bus-${g.key}`);
        // the names are another matter: the voltage at the end of the title
        fault('title voltage', / ([^ ]+) V$/.exec(name)?.[1], want.volts);
        fault('hover', title, want.hover);
        // said on its own account: 0 V only where every source on the bus has an online main meter at 0
        const dead = bus.every(
          (l) => !l.source || (live.get(l.main)?.online && live.get(l.main)!.vll === 0),
        );
        if (!dead && /(?<![\d.,])0(\.0)? V/.test(`${name} ${title}`))
          bad.push(`${states.join(' | ')}: 0 V on a bus that is not dead: ${name} / ${title}`);
      });
      for (const s of shape.sources)
        fault(
          `total of ${s.id}`,
          hover(`dg-supply-${s.id}`),
          `${s.id}: ${expectedTotal(s, buses, state, live)}`,
        );
      if (at.querySelector('.dg-svg')!.textContent!.includes('7,777'))
        bad.push(`${states.join(' | ')}: a figure of an offline meter`);

      // a screen that is not updating: names and dashes, no figure
      view.rerender(diagram(model, live, true));
      for (const g of model.groups) {
        fault('stale title voltage', / ([^ ]+) V$/.exec(nameOf(g.key))?.[1], '—');
        fault('stale bus hover', hover(`dg-bus-${g.key}`), null);
      }
      for (const s of shape.sources) fault('stale supply', hover(`dg-supply-${s.id}`), s.id);
      ran += 1;
      if (ran % PAUSE === 0) await breathe();
    }
    await breathe();
    for (const d of made.values()) d.view.unmount();
    expect(bad.slice(0, 8), `${bad.length} faults`).toEqual([]);
  });

  it('ran every combination, and every pair of states of two of three lines', () => {
    for (const [x, y] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ] as const)
      expect(new Set(THREE.map((t) => `${t[x]} ${t[y]}`)).size).toBe(STATES.length ** 2);
    console.log(`supply cases: ${ran} combinations in ${SHAPES.length} shapes`);
    expect(ran).toBe(TOTAL);
  });
});
