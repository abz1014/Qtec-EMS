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
 * administrator saves, the page reads again, a save succeeds, is refused, fails or loses its answer, the site is
 * switched. Fixed seeds, so a failure repeats. `wanted` is the test's own idea of what the person means to change:
 * what they last typed or chose, until the rules in `edits.ts` say it is done.
 *
 * Two things the rules allow, on purpose:
 * - The tolerance is guarded by the server against the value the person last knew only. Stored empty, somebody stores
 *   2 and empties it again, "2" still in this box: the next save stores 2, and the box showed it all along.
 * - A save that is over ends an edit in a box it did not send when it equals the value stored when Save was pressed,
 *   also one typed while the save ran, after the page had read a newer value: the box then shows the newer one.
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

/** `base`: the stored tolerance the person knew when they began to change it. */
type Wanted = { value: number | null | string; base?: number | null } | undefined;
type Key = Box | 'interval';
const TOLERANCE = 'energyGuardTolerance';
const keyOf = (name: string): Key => (name === 'demandIntervalMin' ? 'interval' : (name as Box));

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
  let wanted: Partial<Record<Key, Wanted>> = {};
  let lastText: Partial<Record<Box, string>> = {};
  let flight: {
    body: SiteSettingsUpdate;
    sent: Sent;
    meant: typeof wanted;
    pressed: SiteSettings;
  } | null = null;
  /** Set by a refusal that showed the stored values, until somebody else saves again. */
  let told = false;
  const steps: string[] = [];

  const act = (a: Action) => (state = edits(state, a));
  const stored = (k: Key, s: SiteSettings) => (k === 'interval' ? intervalOf(s) : (s[k] ?? null));
  /** An edit, the tolerance apart, is done when its number is one of the stored values named. */
  const done = (k: Key, ...when: SiteSettings[]) => {
    if (k !== TOLERANCE && when.some((s) => wanted[k]?.value === stored(k, s))) delete wanted[k];
  };
  const keys = () => Object.keys(wanted) as Key[];
  const read = (next: SiteSettings) => {
    if (JSON.stringify(next) === JSON.stringify(data)) return;
    const before = data;
    data = next;
    act({ do: 'read', data });
    if (!flight) for (const k of keys()) done(k, before, data);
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
      const value = p.error ? text : p.value;
      const now = stored(name, data);
      const began = wanted[name] ? wanted[name].base : (now as number | null);
      const base = name === TOLERANCE ? began : undefined;
      wanted[name] = { value, base };
      if (
        !flight &&
        value === now &&
        (name !== TOLERANCE || (base === now && text === show(data[name])))
      )
        delete wanted[name];
      steps.push(`type ${name} "${text}"`);
    } else if (step === 'choose') {
      const value = pick([15, 30] as const);
      if (value === (state.interval?.value ?? intervalOf(data))) continue;
      act({ do: 'interval', value });
      wanted.interval = { value };
      if (!flight) done('interval', data);
      steps.push(`choose interval ${value}`);
    } else if (step === 'other') {
      const name = pick([...BOXES, 'interval' as const]);
      server =
        name === 'interval'
          ? { ...server, demandIntervalMin: pick([15, 30] as const) }
          : { ...server, [name]: pick(NUMBERS[name]) };
      told = false;
      steps.push(`another admin: ${name} = ${String(stored(name, server))}`);
    } else if (step === 'read') {
      steps.push('read');
      read(server);
    } else if (step === 'save') {
      if (flight) continue;
      const bad = BOXES.some((n) => parse(state.typed[n]?.value ?? show(data[n]), field(n)).error);
      const body = changesOf(state, data, false);
      if (bad || Object.keys(body).length === 0) continue;
      const sent = { typed: state.typed, interval: state.interval?.value, body };
      flight = { body, sent, meant: { ...wanted }, pressed: data };
      act({ do: 'save' });
      steps.push(`save ${JSON.stringify(body)}`);
    } else if (step === 'answer') {
      if (!flight) continue;
      const { body, sent, meant, pressed } = flight;
      const how = pick(['ok', 'ok', 'not stored', 'lost']);
      const { energyGuardToleranceWas: was, ...values } = body;
      const refused =
        values.energyGuardTolerance !== undefined && was !== server.energyGuardTolerance;
      // a refusal whose read fails shows nothing
      const shows = refused && rand(5) > 0;
      steps.push(`answer: ${refused ? `refused (409)${shows ? '' : ', read failed'}` : how}`);
      if (refused && told) return { what: 'refused again after the person was told', steps };
      if (!refused && how !== 'not stored') {
        for (const [name, value] of Object.entries(values))
          if (meant[keyOf(name)]?.value !== value)
            return { what: `wrote ${name} = ${value}, not meant`, steps };
        server = { ...server, ...values };
        // the person's own save, stored: what they were told is old
        told = false;
      }
      flight = null;
      const unsent = () => keys().filter((k) => !Object.keys(body).map(keyOf).includes(k));
      if (!refused && how === 'ok') {
        act({ do: 'saved', res: server, sent });
        for (const k of unsent()) done(k, pressed, server);
        for (const name of Object.keys(values)) {
          const k = keyOf(name);
          if (wanted[k]?.value === meant[k]!.value) delete wanted[k];
          // typed again while the save ran: a change from the saved value
          else if (k === TOLERANCE) wanted[k]!.base = server.energyGuardTolerance ?? null;
        }
        const before = data;
        data = server;
        act({ do: 'read', data });
        // the page reads its own save
        if (before !== data) for (const k of keys()) done(k, data);
      } else {
        act({ do: 'failed', sent, told: shows ? server : undefined });
        for (const k of unsent()) done(k, pressed, shows ? server : data);
        if (shows) {
          told = true;
          if (wanted[TOLERANCE]) wanted[TOLERANCE].base = server.energyGuardTolerance ?? null;
          if (JSON.stringify(server) !== JSON.stringify(data)) {
            data = server;
            act({ do: 'read', data });
            for (const k of keys()) done(k, data);
          }
        }
      }
    } else if (rand(4) === 0) {
      steps.push('switch site and back');
      data = server;
      state = start(data);
      wanted = {};
      lastText = {};
      flight = null;
      told = false;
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
