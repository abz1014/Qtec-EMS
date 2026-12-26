import type { Opt } from './types';

const isPlain = (v: unknown): v is Opt =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  Object.getPrototypeOf(v) === Object.prototype;

/** Keys that must never be copied from an override (prototype pollution). */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const mergeItem = (base: unknown, over: unknown): unknown =>
  isPlain(base) && isPlain(over) ? mergeOption(base, over) : over;

/**
 * Deep-merges `over` into `base`: plain objects merge, arrays merge by index over the base items (so
 * `{ series: [{ barMaxWidth: 12 }] }` tweaks the first series; override items beyond the base length are
 * ignored), everything else is replaced. `__proto__`, `constructor` and `prototype` keys are skipped.
 * `base` is not changed.
 */
export function mergeOption(base: Opt, over?: Opt): Opt {
  if (!over) return base;
  const out: Opt = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (UNSAFE_KEYS.has(k)) continue;
    const cur = out[k];
    if (isPlain(v) && isPlain(cur)) out[k] = mergeOption(cur, v);
    else if (Array.isArray(v) && Array.isArray(cur))
      out[k] = cur.map((x, i) => (i < v.length ? mergeItem(x, v[i]) : x));
    else out[k] = v;
  }
  return out;
}

/** Structural equality for option overrides (plain objects, arrays, primitives; functions by reference). */
export function optionEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    // by index: `every` passes over the holes of a list, and a hole that got a value must be seen
    for (let i = 0; i < a.length; i++) if (!optionEqual(a[i], b[i])) return false;
    return true;
  }
  if (isPlain(a) && isPlain(b)) {
    const ka = Object.keys(a);
    return (
      ka.length === Object.keys(b).length && ka.every((k) => k in b && optionEqual(a[k], b[k]))
    );
  }
  return false;
}
