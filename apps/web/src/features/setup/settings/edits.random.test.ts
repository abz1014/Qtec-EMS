import type { SiteSettings, SiteSettingsUpdate } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import {
  changesOf,
  edits,
  intervalOf,
  parse,
  show,
  start,
  type Action,
  type Edits,
  type Sent,
} from './edits';
import { FIELDS } from './fields';

/**
 * Random orders of what two or three people can do around one open page: type and choose, save, another
 * administrator saves, the page reads again, a save succeeds, fails or loses its answer, the site is switched.
 * Fixed seeds, so a failure repeats. `wanted` is the test's own idea of what the person means to change: what they
 * last typed or chose, until that value is the stored one (or is saved).
 */
const RUNS = 4000;
const STEPS = 30;

const BOXES = ['emissionFactorKgPerKwh', 'energyGuardTolerance'] as const;
type Box = (typeof BOXES)[number];
const field = (name: Box) => FIELDS.find((f) => f.name === name)!;
const TEXTS: Record<Box, string[]> = {
  emissionFactorKgPerKwh: ['', '0.45', '0.450', '0.55', '0.7', '0.', 'x'],
  energyGuardTolerance: ['', '2', '2.', '2.5', '3', '0.5'],
};
const NUMBERS: Record<Box, (number | null)[]> = {
  emissionFactorKgPerKwh: [0.45, 0.55, 0.7],
  energyGuardTolerance: [null, 2, 2.5, 3],
};

type Wanted = { value: number | null | string } | undefined;

function rng(seed: number) {
  let x = seed * 2654435761;
  return (n: number) => {
    x = (Math.imul(x ^ (x >>> 15), 2246822507) + 0x6d2b79f5) >>> 0;
    return x % n;
  };
}

/** Runs one order and returns the steps up to the first broken promise, or null. */
function run(seed: number): { what: string; steps: string[] } | null {
  const rand = rng(seed);
  const pick = <T>(list: T[]) => list[rand(list.length)]!;
  let server: SiteSettings = {
    siteId: 's',
    emissionFactorKgPerKwh: 0.45,
    energyGuardTolerance: null,
    demandIntervalMin: 30,
  } as SiteSettings;
  let data = server;
  let state: Edits = start(data);
  let wanted: Partial<Record<Box | 'interval', Wanted>> = {};
  let lastText: Partial<Record<Box, string>> = {};
  let flight: { body: SiteSettingsUpdate; sent: Sent; meant: typeof wanted } | null = null;
  const steps: string[] = [];

  const act = (a: Action) => (state = edits(state, a));
  const stored = (k: Box | 'interval', s: SiteSettings) =>
    k === 'interval' ? intervalOf(s) : (s[k] ?? null);
  /** What the person meant is stored now: nothing is left of it. */
  const fulfil = () => {
    for (const k of Object.keys(wanted) as (Box | 'interval')[])
      if (wanted[k]?.value === stored(k, data)) delete wanted[k];
  };
  const read = (next: SiteSettings) => {
    if (JSON.stringify(next) === JSON.stringify(data)) return;
    data = next;
    act({ do: 'read', data });
    if (!flight) fulfil();
  };

  const broken = (): string | null => {
    for (const name of BOXES) {
      const shown = state.typed[name]?.value ?? show(data[name]);
      if (shown !== show(data[name]) && shown !== lastText[name])
        return `box ${name} shows "${shown}", never typed`;
      const w = wanted[name];
      if (!w) continue;
      const p = parse(shown, field(name));
      if ((p.error ? shown : p.value) !== w.value)
        return `the typed ${name} ${JSON.stringify(w.value)} is gone, the box shows "${shown}"`;
    }
    const w = wanted.interval;
    if (w && (state.interval?.value ?? intervalOf(data)) !== w.value)
      return `the chosen interval ${String(w.value)} is gone`;
    return null;
  };

  for (let i = 0; i < STEPS; i++) {
    const step = pick([
      'type',
      'type',
      'type',
      'choose',
      'other',
      'read',
      'read',
      'save',
      'answer',
      'switch',
    ]);
    if (step === 'type') {
      const name = pick([...BOXES]);
      const text = pick(TEXTS[name]);
      // a box that already shows this text raises no change event
      if (text === (state.typed[name]?.value ?? show(data[name]))) continue;
      act({ do: 'type', name, text });
      lastText[name] = text;
      const p = parse(text, field(name));
      wanted[name] = { value: p.error ? text : p.value };
      if (!flight && wanted[name]!.value === stored(name, data)) delete wanted[name];
      steps.push(`type ${name} "${text}"`);
    } else if (step === 'choose') {
      const value = pick([15, 30] as const);
      if (value === (state.interval?.value ?? intervalOf(data))) continue;
      act({ do: 'interval', value });
      wanted.interval = { value };
      if (!flight) fulfil();
      steps.push(`choose interval ${value}`);
    } else if (step === 'other') {
      const name = pick([...BOXES, 'interval' as const]);
      server =
        name === 'interval'
          ? { ...server, demandIntervalMin: pick([15, 30] as const) }
          : { ...server, [name]: pick(NUMBERS[name]) };
      steps.push(`another admin: ${name} = ${String(stored(name, server))}`);
    } else if (step === 'read') {
      steps.push('read');
      read(server);
    } else if (step === 'save') {
      if (flight) continue;
      const bad = BOXES.some((n) => parse(state.typed[n]?.value ?? show(data[n]), field(n)).error);
      const body = changesOf(state, data, false);
      if (bad || Object.keys(body).length === 0) continue;
      const sent = { typed: state.typed, interval: state.interval?.value };
      flight = { body, sent, meant: { ...wanted } };
      act({ do: 'save' });
      steps.push(`save ${JSON.stringify(body)}`);
    } else if (step === 'answer') {
      if (!flight) continue;
      const { body, sent, meant } = flight;
      const how = pick(['ok', 'ok', 'not stored', 'lost']);
      const { energyGuardToleranceWas: was, ...values } = body;
      const refused =
        values.energyGuardTolerance !== undefined && was !== server.energyGuardTolerance;
      steps.push(`answer: ${refused ? 'refused (409)' : how}`);
      if (!refused && how !== 'not stored') {
        for (const [key, value] of Object.entries(values)) {
          const k = key === 'demandIntervalMin' ? 'interval' : (key as Box);
          if (meant[k]?.value !== value)
            return { what: `wrote ${key} = ${value}, not meant`, steps };
        }
        server = { ...server, ...values };
      }
      flight = null;
      if (!refused && how === 'ok') {
        act({ do: 'saved', res: server, sent });
        for (const k of Object.keys(meant) as (Box | 'interval')[])
          if (wanted[k]?.value === meant[k]!.value && stored(k, server) === meant[k]!.value)
            delete wanted[k];
        const res = server;
        data = res;
        act({ do: 'read', data });
      } else act({ do: 'failed' });
      fulfil();
    } else if (rand(4) === 0) {
      steps.push('switch site and back');
      data = server;
      state = start(data);
      wanted = {};
      lastText = {};
      flight = null;
    }
    const what = broken();
    if (what) return { what, steps };
  }
  return null;
}

describe('Limits and targets: the edit rules under random orders', () => {
  it(`sends, shows and keeps only what the person typed (${RUNS} orders)`, () => {
    const found = new Map<string, { seed: number; steps: string[] }>();
    for (let seed = 1; seed <= RUNS; seed++) {
      const r = run(seed);
      if (!r) continue;
      const kind = r.what.replace(/"[^"]*"|[\d.]+|null/g, '_');
      const best = found.get(kind);
      if (!best || r.steps.length < best.steps.length)
        found.set(kind, { seed, steps: [...r.steps, `=> ${r.what}`] });
    }
    expect([...found.values()]).toEqual([]);
  });
});
