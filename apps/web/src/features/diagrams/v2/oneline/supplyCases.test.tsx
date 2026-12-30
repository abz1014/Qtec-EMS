import { render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import { layoutOneLine, type OneLineModel } from './layout';
import type { LiveMap, MeterBadge, MeterLive } from './model';
import { OneLine } from './OneLine';
import { tree } from './testTree';

/**
 * Every combination of supplies, transformers, loads, loose meters and main meter states, against what the owner's
 * rules say. The expectation is worked out here from the description of the plant: no helper of the diagram.
 * The second table adds a main meter directly under the site.
 */

type Type = 'utility' | 'solar' | 'generator';
type Spec = Parameters<typeof tree>[0][number];
const STATES = ['none', 'retired', '396 V', '0 V', '3 V', 'lost', 'never'] as const;
/** A main meter's state; 198 V, exactly half of 396 V, is tried in the site's meter only (time). */
type State = (typeof STATES)[number] | '198 V';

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
  /** `main` is the meter that stands under the site itself */
  siteMain?: boolean;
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

const reading = (online: boolean, kw: number, vll: number | null): MeterLive => ({
  online,
  lastSeen: null,
  kw,
  vll,
  iAvg: 1,
  pf: null,
});

const LOADS = ['380 V', '0 V', 'lost'] as const;
type LoadState = (typeof LOADS)[number];

/** The reading of a load: at 380 V, at 0 V, or lost with old figures that must never show. */
const loadLive = (l: { kw: number; v: number }, state: LoadState): MeterLive => {
  if (state === 'lost') return reading(false, 7777, l.v);
  return reading(true, l.kw, state === '0 V' ? 0 : l.v);
};

/**
 * The loads decide only where no main meter shows a high voltage and one reads 0 or 3 V: there they are tried at 0 V
 * and lost too.
 */
const loadStates = (mains: State[]): readonly LoadState[] => {
  if (mains.includes('396 V') || mains.includes('198 V')) return [LOADS[0]];
  if (mains.includes('0 V')) return LOADS;
  // whether 3 V counts depends on what the loads read
  return mains.includes('3 V') ? ['380 V', '0 V'] : [LOADS[0]];
};

/** The reading of a main meter in a state; a lost one still carries old figures, which must never show. */
function mainLive(state: State, i: number): MeterLive | null {
  const kw = 100 * 2 ** i;
  if (state === '396 V') return reading(true, kw, 396);
  if (state === '0 V') return reading(true, kw, 0);
  if (state === '3 V') return reading(true, kw, 3);
  if (state === '198 V') return reading(true, kw, 198);
  if (state === 'lost') return reading(false, 7777, 396);
  return null;
}

const drawnMain = (state: State) => state !== 'none' && state !== 'retired';
const one = (v: number) =>
  v.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
/**
 * Owner: a total is a dash as soon as one meter in it is lost, and says which, or how many; `bare` is a transformer in
 * it that has no meter. A meter's name in these plants is its device id without the "d-".
 */
function totalText(devices: string[], live: LiveMap, bare?: string) {
  if (!devices.length) return '—';
  if (bare) return `— kW (no meter on ${bare})`;
  const lost = devices.filter((d) => !live.get(d)?.online);
  if (lost.length === 1) return `— kW (no reading from ${lost[0]!.slice(2)})`;
  if (lost.length) return `— kW (no reading from ${lost.length} of ${devices.length} meters)`;
  return `${one(devices.reduce((sum, d) => sum + live.get(d)!.kw!, 0))} kW`;
}
const volts = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
/** Owner: a meter that reads less than half of the highest one on the bus does not count; exactly half does. */
const notLow = (values: number[], onBus: number[]) =>
  values.filter((v) => v >= Math.max(0, ...onBus) / 2);
const said = (values: number[]) =>
  `Bus voltage: avg of ${values.length} ${values.length === 1 ? 'meter' : 'meters'}: ${one(volts(values))} V`;

/** What one bus has to say: the voltage in its title, and its hover text. */
function expectedBus(bus: Line[], state: Map<Line, State>, live: LiveMap) {
  const figure = (values: number[], hover: string) => ({
    volts: values.length ? String(Math.round(volts(values))) : '—',
    hover,
  });
  const mains = bus.filter((l) => state.has(l) && drawnMain(state.get(l)!));
  /** the online meters that hang from the bus, the loose ones with them */
  const below = bus
    .flatMap((l) => l.loads)
    .map((l) => live.get(l.device))
    .filter((m) => m?.online)
    .map((m) => m!);
  if (!mains.length) {
    // no main meter on it: the feeders, with their sum
    const all = below.map((m) => m.vll!);
    const v = notLow(all, all);
    const loads = bus.flatMap((l) => l.loads.map((m) => m.device));
    const sum = ` · Sum: ${totalText(loads, live)}`;
    return figure(v, `${v.length ? said(v) : 'Bus voltage: no meter online'}${sum}`);
  }
  const read = mains.map((l) => live.get(l.main)).filter((m) => m?.online);
  const showing = notLow(
    read.map((m) => m!.vll!),
    [...read, ...below].map((m) => m!.vll!),
  ).filter((v) => v !== 0);
  if (showing.length) return figure(showing, said(showing));
  // 0 V needs every source's meter at 0 and nothing below that shows voltage
  const dead =
    bus.filter((l) => l.source).length === mains.filter((l) => l.source).length &&
    read.length === mains.length &&
    below.every((m) => m.vll === 0);
  if (dead)
    return figure(
      read.map(() => 0),
      said(read.map(() => 0)),
    );
  // "no meter online" only where really none on the bus is
  const any = read.length + below.length > 0;
  return figure([], any ? 'Bus voltage: not known' : 'Bus voltage: no meter online');
}

/** The hover total of a supply; null = it cannot be said. */
function expectedTotal(s: Source, buses: Line[][], state: Map<Line, State>, live: LiveMap) {
  const meters: string[] = [];
  let bare: string | undefined;
  for (const bus of buses)
    for (const line of bus.filter((l) => l.source === s)) {
      if (drawnMain(state.get(line)!)) {
        // the site's own meter measures the whole site: it is not the total of solar or a generator
        if (line.siteMain && s.type !== 'utility') return '—';
        meters.push(line.main);
        continue;
      }
      // without its own meter a line says what hangs from it only where no other source stands on the bus
      if (bus.filter((l) => l.source).length > 1) return '—';
      // Setup does not say that solar or a generator feeds the loose meters
      if (s.type !== 'utility' && line.loads.some((l) => l.device === 'd-free')) return '—';
      meters.push(...line.loads.map((l) => l.device));
      // a transformer's line is called "supply/transformer"
      if (!line.loads.length) bare ??= line.key.split('/')[1];
    }
  return totalText(meters, live, bare);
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
const TOTAL = SHAPES.reduce(
  (n, shape) =>
    casesFor(sourceLines(shape).length).reduce(
      (sum, states) => sum + (shape.loads || shape.loose ? loadStates(states).length : 1),
      n,
    ),
  0,
);
const breathe = () => new Promise((done) => setTimeout(done, 0));
// also between the tests, which compute without a pause while the runner's own messages wait
afterEach(breathe);
/** Cases between two pauses: a pause costs more than a case. */
const PAUSE = 10;

/** One drawing for each set of meters in a plant; the states only change its readings. */
type Made = Map<
  string,
  { model: OneLineModel; view: ReturnType<typeof render>; parts: Map<string, Element> }
>;

interface Case {
  /** which of the plant's drawings */
  drawing: string;
  /** what a fault says of the case */
  said: string;
  plant: () => HierarchyResponse;
  sources: Source[];
  buses: Line[][];
  /** the state of the main meter of every line that has a place for one */
  state: Map<Line, State>;
  live: Map<string, MeterLive>;
  /** the screen that is not updating is tried too */
  stale: boolean;
}

function check(c: Case, made: Made, bad: string[]) {
  const { buses, state, live } = c;
  let drawing = made.get(c.drawing);
  if (!drawing) {
    const model = layoutOneLine(c.plant());
    const view = render(diagram(model, live, false));
    // looked up once: a search of the drawing costs more than everything else in a case
    const parts = new Map(
      [...view.container.querySelectorAll('[data-testid]')].map((e) => [
        e.getAttribute('data-testid')!,
        e,
      ]),
    );
    drawing = { model, view, parts };
    made.set(c.drawing, drawing);
  } else drawing.view.rerender(diagram(drawing.model, live, false));
  const { model, view, parts } = drawing;
  const at = view.container;
  const hover = (id: string) => {
    const part = parts.get(id);
    return [...(part?.children ?? [])].find((c) => c.tagName === 'title')?.textContent ?? null;
  };
  const fault = (what: string, got: unknown, want: unknown) => {
    if (got !== want) bad.push(`${c.said}: ${what}: ${String(got)}, expected ${String(want)}`);
  };
  const groups = buses.map((bus) =>
    model.groups.find((g) => g.branches.some((b) => b.key === bus[0]!.key)),
  );
  fault('buses', model.groups.length, buses.length);
  const nameOf = (key: string) => parts.get(`dg-bus-${key}`)!.nextElementSibling!.textContent!;

  buses.forEach((bus, i) => {
    const g = groups[i]!;
    fault('lines on the bus', g.branches.map((b) => b.key).join(), bus.map((l) => l.key).join());
    const want = expectedBus(bus, state, live);
    const name = nameOf(g.key);
    const title = hover(`dg-bus-${g.key}`);
    // the names are another matter: the voltage at the end of the title
    fault('title voltage', / ([^ ]+) V$/.exec(name)?.[1], want.volts);
    fault('hover', title, want.hover);
    // said on its own account: 0 V only where every source on the bus has an online main meter at 0
    const online = [...bus.map((l) => l.main), ...bus.flatMap((l) => l.loads.map((m) => m.device))]
      .map((id) => live.get(id))
      .filter((m) => m?.online);
    const fed = bus.some((l) => state.has(l) && drawnMain(state.get(l)!));
    const dead =
      online.length > 0 &&
      online.every((m) => m!.vll === 0) &&
      (!fed || bus.every((l) => !l.source || live.get(l.main)?.online));
    if (!dead && /(?<![\d.,])0(\.0)? V/.test(`${name} ${title}`))
      bad.push(`${c.said}: 0 V on a bus that is not dead: ${name} / ${title}`);
  });
  for (const s of c.sources)
    fault(
      `total of ${s.id}`,
      hover(`dg-supply-${s.id}`),
      `${s.id}: ${expectedTotal(s, buses, state, live)}`,
    );
  if (at.querySelector('.dg-svg')!.textContent!.includes('7,777'))
    bad.push(`${c.said}: a figure of an offline meter`);

  if (!c.stale) return;
  // a screen that is not updating: names and dashes, no figure
  view.rerender(diagram(model, live, true));
  for (const g of model.groups) {
    fault('stale title voltage', / ([^ ]+) V$/.exec(nameOf(g.key))?.[1], '—');
    fault('stale bus hover', hover(`dg-bus-${g.key}`), null);
  }
  for (const s of c.sources) fault('stale supply', hover(`dg-supply-${s.id}`), s.id);
}

describe('supplies, main meters and loads in every combination', () => {
  let ran = 0;

  it.each(SHAPES.map((shape) => [shape.name, shape] as const))('%s', async (_name, shape) => {
    const lines = linesOf(shape);
    const sources = lines.filter((l) => l.source);
    const buses = busesOf(lines);
    const bad: string[] = [];
    const made: Made = new Map();
    for (const states of casesFor(sources.length)) {
      const state = new Map(sources.map((l, i) => [l, states[i]!]));
      for (const load of shape.loads || shape.loose ? loadStates(states) : [LOADS[0]]) {
        const live = new Map<string, MeterLive>(
          lines.flatMap((l) => l.loads).map((l) => [l.device, loadLive(l, load)]),
        );
        sources.forEach((l, i) => {
          const m = mainLive(states[i]!, i);
          if (m) live.set(l.main, m);
        });
        check(
          {
            drawing: states.map((s) => (drawnMain(s) ? 'main' : s)).join(),
            said: `${states.join(' | ')}, loads ${load}`,
            plant: () => build(shape, lines, states),
            sources: shape.sources,
            buses,
            state,
            live,
            stale: load === LOADS[0],
          },
          made,
          bad,
        );
        ran += 1;
        if (ran % PAUSE === 0) await breathe();
      }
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

/**
 * A main meter directly under the site. The drawing gives it to the first supply without a transformer that has no
 * main meter of its own; beside one that has, it is one more feeder of that supply; where every supply has a
 * transformer, it is the main meter of the meters under no supply.
 */
const SITE_STATES = ['none', '396 V', '0 V', 'lost', '198 V'] as const;
const OWN_STATES = ['none', '396 V', '0 V'] as const;

/** Every kind of supply in every place. */
const ORDERS: Type[][] = [
  ['utility'],
  ['solar'],
  ['generator'],
  ['utility', 'solar'],
  ['solar', 'utility'],
  ['utility', 'generator'],
  ['generator', 'utility'],
  ['solar', 'generator'],
  ['generator', 'solar'],
  ['utility', 'solar', 'generator'],
  ['utility', 'generator', 'solar'],
  ['solar', 'utility', 'generator'],
  ['solar', 'generator', 'utility'],
  ['generator', 'utility', 'solar'],
  ['generator', 'solar', 'utility'],
];

/**
 * Own main meters of the lines, and the site's. One line: all. Two or three: fifteen rows (time), for every state a of
 * the first and number s of the site's, the others are a + s and a + 2s: every pair of states occurs.
 */
function siteCases(n: number): { own: State[]; site: State }[] {
  return OWN_STATES.flatMap((_, a) =>
    SITE_STATES.map((site, s) => ({
      own: [a, a + s, a + 2 * s].slice(0, n).map((i) => OWN_STATES[i % 3]!),
      site,
    })),
  );
}

interface SiteShape {
  name: string;
  sources: Source[];
  loads: boolean;
}

/** Each supply with or without a transformer. Without loads too where all have one: the site's meter then moves. */
const SITE_SHAPES: SiteShape[] = ORDERS.flatMap((types) =>
  Array.from({ length: 2 ** types.length }, (_, mask) => {
    const sources = types.map((type, i) => src(`s${i}`, type, (mask >> i) & 1));
    const all = mask === 2 ** types.length - 1;
    const name = `${types.join('+')}, transformers ${sources.map((s) => s.transformers).join('')}`;
    return (all ? [true, false] : [true]).map((loads) => ({
      name: `${name}${loads ? '' : ', no loads'}`,
      sources,
      loads,
    }));
  }).flat(),
);

function siteCase({ sources, loads }: SiteShape, own: State[], site: State, load: LoadState): Case {
  const shape: Shape = { name: '', sources, loads, loose: false };
  const lines = linesOf(shape);
  const state = new Map(lines.map((l, i) => [l, own[i]!]));
  const live = new Map<string, MeterLive>(
    lines.flatMap((l) => l.loads).map((l) => [l.device, loadLive(l, load)]),
  );
  lines.forEach((l, i) => {
    const m = mainLive(own[i]!, i);
    if (m) live.set(l.main, m);
  });
  const siteLive = mainLive(site, 5);
  if (siteLive) live.set('d-sitem', siteLive);
  const host = lines.find((l) => !l.source!.transformers);
  if (site !== 'none' && host && !drawnMain(state.get(host)!)) {
    host.main = 'd-sitem';
    host.siteMain = true;
    state.set(host, site);
  } else if (site !== 'none' && host) {
    // beside the host's own main meter it is one more feeder there
    host.loads.push({ device: 'd-sitem', kw: 3200, v: 396 });
  }
  const buses = busesOf(lines);
  if (site !== 'none' && !host) {
    const loose: Line = { key: 'site', source: null, main: 'd-sitem', loads: [], siteMain: true };
    state.set(loose, site);
    // it joins the one bus of a plant without loads, else it has its own
    if (buses.length === 1 && buses[0]!.every((l) => !l.loads.length)) buses[0]!.push(loose);
    else buses.push([loose]);
  }
  return {
    drawing: [...own.map((s) => (drawnMain(s) ? 'main' : s)), site === 'none'].join(),
    said: `${own.join(' | ')}, site ${site}, loads ${load}`,
    stale: load === LOADS[0],
    plant: () => {
      const h = build(shape, linesOf(shape), own);
      if (site === 'none') return h;
      const meter = tree([{ id: 'sitem', parent: 'site', kind: 'meter', total: true }]).nodes[0]!;
      return { ...h, nodes: [...h.nodes, { ...meter, sortOrder: h.nodes.length }] };
    },
    sources,
    buses,
    state,
    live,
  };
}

describe('a main meter directly under the site', () => {
  let ran = 0;

  it.each(SITE_SHAPES.map((shape) => [shape.name, shape] as const))('%s', async (_name, shape) => {
    const bad: string[] = [];
    const made: Made = new Map();
    for (const { own, site } of siteCases(shape.sources.length)) {
      for (const load of shape.loads ? loadStates([...own, site]) : [LOADS[0]]) {
        check(siteCase(shape, own, site, load), made, bad);
        ran += 1;
        if (ran % PAUSE === 0) await breathe();
      }
    }
    await breathe();
    for (const d of made.values()) d.view.unmount();
    expect(bad.slice(0, 8), `${bad.length} faults`).toEqual([]);
  });

  it('ran every combination, and every pair of states of the lines and the site', () => {
    for (const n of [1, 2, 3]) {
      const rows = siteCases(n).map((c) => [...c.own, c.site]);
      // the site's state stands last
      for (let x = 0; x <= n; x += 1)
        for (let y = x + 1; y <= n; y += 1)
          expect(new Set(rows.map((r) => `${r[x]} ${r[y]}`)).size).toBe(y === n ? 15 : 9);
    }
    console.log(`site meter cases: ${ran} combinations in ${SITE_SHAPES.length} shapes`);
    expect(ran).toBe(
      SITE_SHAPES.reduce(
        (n, shape) =>
          siteCases(shape.sources.length).reduce(
            (sum, c) => sum + (shape.loads ? loadStates([...c.own, c.site]).length : 1),
            n,
          ),
        0,
      ),
    );
  });
});

/**
 * Buses without a main meter, and areas: a utility (with or without a transformer) over an area in which an area
 * stands, and one feeder under the utility or under a generator on the same bus. The area has its own meter or none.
 */
const FEEDER = ['0 V', '396 V', '0.6 V', 'lost', 'no voltage'] as const;
const AREA = ['396 V', '0 V', 'lost', 'none', 'no voltage'] as const;
/** The second feeder is tried at exactly half of 396 V too; the others not (time). */
const SECOND = [...FEEDER, '198 V'] as const;
const VOLTS = { '0 V': 0, '396 V': 396, '198 V': 198, '0.6 V': 0.6, 'no voltage': null } as const;
const FEEDER_SHAPES = ['utility', 'utility with a transformer', 'utility and generator'] as const;

function feederPlant(shape: (typeof FEEDER_SHAPES)[number], own: boolean): HierarchyResponse {
  const tx = shape === 'utility with a transformer';
  const top = tx ? 't' : 'u';
  const specs: Spec[] = [
    { id: 'site', parent: null, kind: 'site' },
    { id: 'u', parent: 'site', kind: 'supply' },
    ...(tx ? [{ id: 't', parent: 'u', kind: 'transformer' as const }] : []),
    { id: 'a', parent: top, kind: 'area' },
    ...(own ? [{ id: 'am', parent: 'a', kind: 'meter' as const, total: true }] : []),
    { id: 'g1', parent: 'a', kind: 'meter' },
    { id: 'b', parent: 'a', kind: 'area' },
    { id: 'g2', parent: 'b', kind: 'meter' },
  ];
  if (shape === 'utility and generator') specs.push({ id: 'gen', parent: 'site', kind: 'supply' });
  specs.push({
    id: 'f',
    parent: shape === 'utility and generator' ? 'gen' : top,
    kind: 'meter',
  });
  const h = tree(specs);
  return {
    ...h,
    nodes: h.nodes.map((n) => (n.id === 'gen' ? { ...n, supplyType: 'generator' as const } : n)),
  };
}

/** What is said of the meters `averaged`, with `onIt` every meter on the bus or in the area. */
function saidOf(averaged: string[], onIt: string[], live: LiveMap) {
  const online = (ids: string[]) => ids.map((id) => live.get(id)).filter((m) => m?.online);
  // a meter can be online and send no voltage
  const read = (ids: string[]) => online(ids).flatMap((m) => (m!.vll === null ? [] : [m!.vll]));
  const values = notLow(read(averaged), read(onIt));
  if (!values.length) {
    const any = online(onIt).length > 0;
    return { volts: '—', hover: any ? 'Bus voltage: not known' : 'Bus voltage: no meter online' };
  }
  // 0 V, as written in whole volts, only where no meter on it reads as much as that
  if (Math.round(volts(values)) === 0 && read(onIt).some((v) => Math.round(v) > 0))
    return { volts: '—', hover: 'Bus voltage: not known' };
  return { volts: String(Math.round(volts(values))), hover: said(values) };
}

describe('buses without a main meter, and areas', () => {
  it.each(FEEDER_SHAPES)('%s', async (shape) => {
    const bad: string[] = [];
    const made = new Map<boolean, { model: OneLineModel; view: ReturnType<typeof render> }>();
    let ran = 0;
    for (const am of AREA)
      for (const f of FEEDER)
        for (const g1 of FEEDER)
          for (const g2 of SECOND) {
            const states = { f, g1, g2, am };
            const live = new Map<string, MeterLive>();
            Object.entries(states).forEach(([id, state], i) => {
              if (state === 'none') return;
              const kw = 10 * 2 ** i;
              live.set(
                `d-${id}`,
                state === 'lost' ? reading(false, 7777, 396) : reading(true, kw, VOLTS[state]),
              );
            });
            const own = am !== 'none';
            let drawing = made.get(own);
            if (!drawing) {
              const model = layoutOneLine(feederPlant(shape, own));
              drawing = { model, view: render(diagram(model, live, false)) };
              made.set(own, drawing);
            } else drawing.view.rerender(diagram(drawing.model, live, false));
            const { model, view } = drawing;
            const q = (sel: string) => view.container.querySelector(sel);
            const hover = (id: string) => q(`[data-testid="${id}"] > title`)?.textContent ?? null;
            const fault = (what: string, got: unknown, want: unknown) => {
              if (got !== want)
                bad.push(
                  `${Object.values(states).join(' | ')}: ${what}: ${String(got)}, expected ${String(want)}`,
                );
            };
            fault('buses', model.groups.length, 1);
            const bus = saidOf(['d-f', 'd-g1', 'd-g2'], ['d-f', 'd-g1', 'd-g2', 'd-am'], live);
            // the area's own total wins over what is inside it
            const sum = own ? ['d-f', 'd-am'] : ['d-f', 'd-g1', 'd-g2'];
            const key = model.groups[0]!.key;
            fault(
              'title voltage',
              / ([^ ]+) V$/.exec(q('.dg-busname')!.textContent!)?.[1],
              bus.volts,
            );
            fault(
              'bus hover',
              hover(`dg-bus-${key}`),
              `${bus.hover} · Sum: ${totalText(sum, live)}`,
            );
            fault(
              'area a',
              hover('dg-gv-a'),
              saidOf(['d-g1', 'd-g2'], ['d-am', 'd-g1', 'd-g2'], live).hover,
            );
            fault('area b', hover('dg-gv-b'), saidOf(['d-g2'], ['d-g2'], live).hover);
            ran += 1;
            if (ran % PAUSE === 0) await breathe();
          }
    for (const d of made.values()) d.view.unmount();
    expect(ran).toBe(AREA.length * FEEDER.length ** 2 * SECOND.length);
    expect(bad.slice(0, 8), `${bad.length} faults`).toEqual([]);
  });
});
