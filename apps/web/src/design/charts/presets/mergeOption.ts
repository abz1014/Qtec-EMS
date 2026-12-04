import type { Opt } from './types';

const isPlain = (v: unknown): v is Opt =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  Object.getPrototypeOf(v) === Object.prototype;

const mergeItem = (base: unknown, over: unknown): unknown =>
  isPlain(base) && isPlain(over) ? mergeOption(base, over) : over;

/**
 * Deep-merges `over` into `base`: plain objects merge, arrays merge by index (so `{ series: [{ barMaxWidth: 12 }] }`
 * tweaks the first series), everything else is replaced. `base` is not changed.
 */
export function mergeOption(base: Opt, over?: Opt): Opt {
  if (!over) return base;
  const out: Opt = { ...base };
  for (const [k, v] of Object.entries(over)) {
    const cur = out[k];
    if (isPlain(v) && isPlain(cur)) out[k] = mergeOption(cur, v);
    else if (Array.isArray(v) && Array.isArray(cur))
      out[k] = [
        ...cur.map((x, i) => (i < v.length ? mergeItem(x, v[i]) : x)),
        ...v.slice(cur.length),
      ];
    else out[k] = v;
  }
  return out;
}
