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
 * 1. An edit begins when the person types or chooses something other than what is stored, and remembers that stored value; for the tolerance, a refused save that has told the person the value stored now makes it remember that one.
 * 2. It ends when a save that sent what is in it succeeds (what was typed meanwhile stays, and remembers the saved value), when the site is switched, or when the person puts the stored value back as it is shown (the tolerance only while the value it remembers is still the stored one; nothing ends by typing while a save runs).
 * 3. A read ends the edit of any other box when its number equals the value stored just before the read or just after it; a read never ends a tolerance edit, and while a save runs a read ends nothing.
 * 4. When a save is over, success or failure, rule 3 is applied to the boxes it did not send, between the values stored when Save was pressed and stored now.
 * 5. Only edits that differ from the stored value are sent, the tolerance with the value it remembers, so that the server can refuse an old one.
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
  /** The stored values when Save was pressed. */
  pressed: SiteSettings;
  typed: Partial<Record<FieldName, Edit<string, number | null>>>;
  interval?: Edit<DemandIntervalMin>;
  method?: Edit<DemandMethod>;
}

export interface Sent {
  typed: Edits['typed'];
  interval?: DemandIntervalMin;
  method?: DemandMethod;
  /** What was sent. */
  body: SiteSettingsUpdate;
}

export type Action =
  | { do: 'type'; name: FieldName; text: string }
  | { do: 'interval'; value: DemandIntervalMin }
  | { do: 'method'; value: DemandMethod }
  | { do: 'read'; data: SiteSettings }
  | { do: 'save' }
  | { do: 'saved'; res: SiteSettings; sent: Sent }
  /** `told`: the save was refused, and the person is shown the stored values read after that. */
  | { do: 'failed'; sent: Sent; told?: SiteSettings };

export const start = (data: SiteSettings): Edits => ({
  seen: data,
  saving: false,
  pressed: data,
  typed: {},
});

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

/**
 * Rule 3: the edits left when `now` is stored where `before` was. Those of the boxes in `sent` are left alone: only the
 * save that carried them says what became of them.
 */
function settle(
  s: Edits,
  before: SiteSettings,
  now: SiteSettings,
  sent: SiteSettingsUpdate = {},
): Edits {
  const typed = Object.fromEntries(
    FIELDS.flatMap((f) => {
      const e = s.typed[f.name];
      if (!e) return [];
      const p = parse(e.value, f);
      const done =
        f.name !== KEEPS_FROM &&
        !(f.name in sent) &&
        !p.error &&
        (p.value === (now[f.name] ?? null) || p.value === (before[f.name] ?? null));
      return done ? [] : [[f.name, e]];
    }),
  );
  const choice = <V>(
    e: Edit<V> | undefined,
    of: (s: SiteSettings) => V,
    key: keyof SiteSettingsUpdate,
  ) => (e && !(key in sent) && (e.value === of(now) || e.value === of(before)) ? undefined : e);
  return {
    ...s,
    seen: now,
    typed,
    interval: choice(s.interval, intervalOf, 'demandIntervalMin'),
    method: choice(s.method, methodOf, 'demandMethod'),
  };
}

/** After a save that succeeded: what it sent is done, and one made while it ran stays, now from the saved value. */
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
      return { ...s, saving: true, pressed: s.seen };
    case 'saved': {
      const { sent, res } = a;
      const done: Edits = {
        ...s,
        saving: false,
        typed: Object.fromEntries(
          FIELDS.flatMap(({ name }) => {
            const left =
              name in sent.body
                ? afterSave(s.typed[name], sent.typed[name]?.value, res[name] ?? null)
                : s.typed[name];
            return left ? [[name, left]] : [];
          }),
        ),
        interval:
          'demandIntervalMin' in sent.body
            ? afterSave(s.interval, sent.interval, intervalOf(res))
            : s.interval,
        method:
          'demandMethod' in sent.body ? afterSave(s.method, sent.method, methodOf(res)) : s.method,
      };
      return settle(done, s.pressed, res, sent.body);
    }
    case 'failed': {
      const left = settle({ ...s, saving: false }, s.pressed, a.told ?? s.seen, a.sent.body);
      const tolerance = left.typed[KEEPS_FROM];
      if (!a.told || !tolerance) return left;
      const from = a.told[KEEPS_FROM] ?? null;
      return { ...left, typed: { ...left.typed, [KEEPS_FROM]: { ...tolerance, from } } };
    }
  }
}

/** Rule 5: only what the person changed is sent, so the audit log names exactly what changed. */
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
