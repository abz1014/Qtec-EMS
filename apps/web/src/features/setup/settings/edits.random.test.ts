import type { SiteSettings, SiteSettingsUpdate } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import {
  changesOf,
  edits,
  intervalOf,
  methodOf,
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

const BOXES = ['emissionFactorKgPerKwh', 'energyGuardTolerance', 'voltageAlarmPct'] as const;
type Box = (typeof BOXES)[number];
const field = (name: Box) => FIELDS.find((f) => f.name === name)!;
const TEXTS: Record<Box, string[]> = {
  emissionFactorKgPerKwh: ['', '0.45', '0.450', '0.55', '0.7', '0.', 'x'],
  energyGuardTolerance: ['', '2', '2.', '2.5', '3', '0.5'],
  voltageAlarmPct: ['', '5', '5.0', '6', 'x'],
};
const NUMBERS: Record<Box, (number | null)[]> = {
  emissionFactorKgPerKwh: [0.45, 0.55, 0.7],
  energyGuardTolerance: [null, 2, 2.5, 3],
  voltageAlarmPct: [null, 5, 6],
};

/** `base`: the stored tolerance the person knew when they began to change it. */
type Wanted = { value: number | null | string; base?: number | null } | undefined;
type Key = Box | 'interval' | 'method';
const TOLERANCE = 'energyGuardTolerance';
const BODY = { interval: 'demandIntervalMin', method: 'demandMethod' } as const;
const bodyName = (k: Key) => (k === 'interval' || k === 'method' ? BODY[k] : k);
const sorted = (o: object) => JSON.stringify(Object.entries(o).sort());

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
  const steps: string[] = [];

  const act = (a: Action) => (state = edits(state, a));
  const stored = (k: Key, s: SiteSettings) =>
    k === 'interval' ? intervalOf(s) : k === 'method' ? methodOf(s) : (s[k] ?? null);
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

  /** What Save should send now: everything wanted that is not stored, the tolerance with what it was made from. */
  const expected = () => {
    const body: Record<string, unknown> = {};
    for (const k of keys())
      if (wanted[k]!.value !== stored(k, data)) body[bodyName(k)] = wanted[k]!.value;
    if (TOLERANCE in body) body.energyGuardToleranceWas = wanted[TOLERANCE]!.base;
    return body;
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
    for (const k of ['interval', 'method'] as const) {
      const w = wanted[k];
      if (w && (state[k]?.value ?? stored(k, data)) !== w.value)
        return `the chosen ${k} ${String(w.value)} is gone`;
    }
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
      const k = pick(['interval', 'method'] as const);
      const a: Action =
        k === 'interval'
          ? { do: k, value: pick([15, 30] as const) }
          : { do: k, value: pick(['fixed', 'sliding'] as const) };
      if (a.value === (state[k]?.value ?? stored(k, data))) continue;
      act(a);
      wanted[k] = { value: a.value };
      if (!flight) done(k, data);
      steps.push(`choose ${k} ${a.value}`);
    } else if (step === 'other') {
      const name = pick([...BOXES, 'interval' as const, 'method' as const]);
      server =
        name === 'interval'
          ? { ...server, demandIntervalMin: pick([15, 30] as const) }
          : name === 'method'
            ? { ...server, demandMethod: pick(['fixed', 'sliding'] as const) }
            : { ...server, [name]: pick(NUMBERS[name]) };
      steps.push(`another admin: ${name} = ${String(stored(name, server))}`);
    } else if (step === 'read') {
      steps.push('read');
      read(server);
    } else if (step === 'save') {
      if (flight) continue;
      const bad = BOXES.some((n) => parse(state.typed[n]?.value ?? show(data[n]), field(n)).error);
      const body = changesOf(state, data, false);
      if (bad) continue;
      if (sorted(body) !== sorted(expected()))
        return {
          what: `Save would send ${JSON.stringify(body)}, wanted ${JSON.stringify(expected())}`,
          steps,
        };
      if (Object.keys(body).length === 0) continue;
      const sent = {
        typed: state.typed,
        interval: state.interval?.value,
        method: state.method?.value,
        body,
      };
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
      if (!refused && how !== 'not stored') server = { ...server, ...values };
      flight = null;
      const sentKeys = keys()
        .concat(Object.keys(meant) as Key[])
        .filter((k) => bodyName(k) in body);
      const unsent = () => keys().filter((k) => !(bodyName(k) in body));
      if (!refused && how === 'ok') {
        act({ do: 'saved', res: server, sent });
        for (const k of unsent()) done(k, pressed, server);
        for (const k of new Set(sentKeys)) {
          const same =
            k === 'interval' || k === 'method'
              ? wanted[k]?.value === meant[k]!.value
              : sent.typed[k]?.value === lastText[k];
          if (same) delete wanted[k];
          // typed again while the save ran: a change from the saved value
          else if (k === TOLERANCE && wanted[k])
            wanted[k].base = server.energyGuardTolerance ?? null;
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
          // nothing of the refused tolerance is left
          delete wanted[TOLERANCE];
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
