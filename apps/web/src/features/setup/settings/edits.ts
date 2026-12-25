import {
  DEFAULT_DEMAND_SETUP,
  type DemandIntervalMin,
  type DemandMethod,
  type SiteSettings,
  type SiteSettingsUpdate,
} from '@qtech-ems/contracts';
import { FIELDS, type FieldName, type LimitField } from './fields';

/*
 * What the form keeps of what the person did, apart from the stored values:
 * 1. An edit begins when the person types or chooses something other than what is stored, and remembers that stored value.
 * 2. It ends when it is saved, when the site is switched, or when the person puts the stored value back (the tolerance only while the value it remembers is still the stored one; nothing ends by typing while a save runs).
 * 3. A read ends it when its number equals the value stored just before the read or just after it (after a failed save: the value stored now), but the tolerance only when it equals the value it remembers.
 * 4. Only edits that differ from the stored value are sent, the tolerance with the value it remembers, so that the server can refuse an old one.
 */

/** Something the person typed or chose, and the stored value they changed it from. */
export interface Edit<V, F = V> {
  value: V;
  from: F;
}

export interface Edits {
  /** The stored values as last read. */
  seen: SiteSettings;
  saving: boolean;
  typed: Partial<Record<FieldName, Edit<string, number | null>>>;
  interval?: Edit<DemandIntervalMin>;
  method?: Edit<DemandMethod>;
}

export interface Sent {
  typed: Edits['typed'];
  interval?: DemandIntervalMin;
  method?: DemandMethod;
}

export type Action =
  | { do: 'type'; name: FieldName; text: string }
  | { do: 'interval'; value: DemandIntervalMin }
  | { do: 'method'; value: DemandMethod }
  | { do: 'read'; data: SiteSettings }
  | { do: 'save' }
  | { do: 'saved'; res: SiteSettings; sent: Sent }
  | { do: 'failed' };

export const start = (data: SiteSettings): Edits => ({ seen: data, saving: false, typed: {} });

export const show = (n: number | null | undefined) =>
  n === null || n === undefined ? '' : String(n);
export const intervalOf = (s: SiteSettings) =>
  s.demandIntervalMin ?? DEFAULT_DEMAND_SETUP.intervalMin;
export const methodOf = (s: SiteSettings) => s.demandMethod ?? DEFAULT_DEMAND_SETUP.method;

/** Blank means "not set" (null); otherwise a positive number within the field's bounds. */
export function parse(text: string, f: LimitField): { value: number | null; error?: string } {
  const t = text.trim();
  if (t === '') return { value: null };
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0)
    return { value: null, error: 'Enter a number above 0, or leave blank' };
  if (f.min !== undefined && n < f.min) return { value: null, error: `Must be at least ${f.min}` };
  if (n > f.max) return { value: null, error: `Must be at most ${f.max}` };
  return { value: n };
}

/** The server refuses it when it was changed from an old value. */
const KEEPS_FROM: FieldName = 'energyGuardTolerance';

/** Rules 1 and 2: the edit after the person typed or chose `value`; `same` is the stored value as shown. */
function nextEdit<V, F>(
  prev: Edit<V, F> | undefined,
  value: V,
  stored: F,
  same: V,
  saving: boolean,
  keepsFrom = false,
): Edit<V, F> | undefined {
  if (!saving && value === same && !(keepsFrom && prev && prev.from !== stored)) return undefined;
  return { value, from: prev ? prev.from : stored };
}

/** Rule 3: the edits left after a read that found `now` stored where `before` was. */
function settle(s: Edits, before: SiteSettings, now: SiteSettings): Edits {
  const typed = Object.fromEntries(
    FIELDS.flatMap((f) => {
      const e = s.typed[f.name];
      if (!e) return [];
      const p = parse(e.value, f);
      const done =
        !p.error &&
        (f.name === KEEPS_FROM
          ? p.value === e.from
          : p.value === (now[f.name] ?? null) || p.value === (before[f.name] ?? null));
      return done ? [] : [[f.name, e]];
    }),
  );
  const choice = <V>(e: Edit<V> | undefined, of: (s: SiteSettings) => V) =>
    e && (e.value === of(now) || e.value === of(before)) ? undefined : e;
  return {
    ...s,
    seen: now,
    typed,
    interval: choice(s.interval, intervalOf),
    method: choice(s.method, methodOf),
  };
}

/** The edits left after a save: the saved ones are done, one made while it ran stays, now from the saved value. */
function afterSave<V, F>(edit: Edit<V, F> | undefined, sent: V | undefined, saved: F) {
  return !edit || edit.value === sent ? undefined : { value: edit.value, from: saved };
}

export function edits(s: Edits, a: Action): Edits {
  switch (a.do) {
    case 'type': {
      const stored = s.seen[a.name] ?? null;
      const next = nextEdit(
        s.typed[a.name],
        a.text,
        stored,
        show(stored),
        s.saving,
        a.name === KEEPS_FROM,
      );
      const typed = { ...s.typed };
      delete typed[a.name];
      return { ...s, typed: next ? { ...typed, [a.name]: next } : typed };
    }
    case 'interval': {
      const stored = intervalOf(s.seen);
      return { ...s, interval: nextEdit(s.interval, a.value, stored, stored, s.saving) };
    }
    case 'method': {
      const stored = methodOf(s.seen);
      return { ...s, method: nextEdit(s.method, a.value, stored, stored, s.saving) };
    }
    case 'read':
      // while a save runs, what counts as stored is about to change: nothing ends
      return s.saving ? { ...s, seen: a.data } : settle(s, s.seen, a.data);
    case 'save':
      return { ...s, saving: true };
    case 'saved':
      return {
        seen: a.res,
        saving: false,
        typed: Object.fromEntries(
          FIELDS.flatMap(({ name }) => {
            const left = afterSave(s.typed[name], a.sent.typed[name]?.value, a.res[name] ?? null);
            return left ? [[name, left]] : [];
          }),
        ),
        interval: afterSave(s.interval, a.sent.interval, intervalOf(a.res)),
        method: afterSave(s.method, a.sent.method, methodOf(a.res)),
      };
    case 'failed':
      return settle({ ...s, saving: false }, s.seen, s.seen);
  }
}

/** Rule 4: only what the person changed is sent, so the audit log names exactly what changed. */
export function changesOf(s: Edits, data: SiteSettings, fromBill: boolean): SiteSettingsUpdate {
  const changes: SiteSettingsUpdate = Object.fromEntries(
    FIELDS.flatMap((f) => {
      // with one utility connection the contract demand is typed on the bill page
      const e = fromBill && f.name === 'contractMdiKw' ? undefined : s.typed[f.name];
      if (!e) return [];
      const p = parse(e.value, f);
      return p.error || p.value === (data[f.name] ?? null) ? [] : [[f.name, p.value]];
    }),
  );
  const interval = s.interval?.value ?? intervalOf(data);
  const method = s.method?.value ?? methodOf(data);
  if (interval !== intervalOf(data)) changes.demandIntervalMin = interval;
  if (method !== methodOf(data)) changes.demandMethod = method;
  const tolerance = s.typed[KEEPS_FROM];
  if (changes.energyGuardTolerance !== undefined && tolerance)
    changes.energyGuardToleranceWas = tolerance.from;
  return changes;
}
