/**
 * THD display rule (owner 2026-12-04, DEV-018): THD is optional. A meter that does not report THD shows
 * "Not measured", never a zero or an error. Display helpers only; no schema change.
 */
export const NOT_MEASURED = 'Not measured';

const THD_KEY = /^thd_[iv]_/;

/**
 * True when the meter reports THD. Pass the tag keys of the template, or the latest values / a trend series
 * as `Record<tag, number|null>` (then at least one THD value must be finite), or the points of one series.
 */
export function isThdReported(
  source:
    | readonly string[]
    | Readonly<Record<string, number | null | undefined>>
    | readonly (number | null | undefined)[],
): boolean {
  if (Array.isArray(source)) {
    const arr = source as readonly (string | number | null | undefined)[];
    // a list of tag keys, or the points of one series
    return arr.some((x) =>
      typeof x === 'string' ? THD_KEY.test(x) : typeof x === 'number' && Number.isFinite(x),
    );
  }
  return Object.entries(source as Record<string, number | null | undefined>).some(
    ([k, v]) => THD_KEY.test(k) && typeof v === 'number' && Number.isFinite(v),
  );
}

/** A THD percentage rounded to 2 decimals, or "Not measured" when the value is missing. */
export function formatThd(value: number | null | undefined): number | typeof NOT_MEASURED {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.round(value * 100) / 100
    : NOT_MEASURED;
}

/** Text for a cell: "2.4 %" or "Not measured". */
export function thdText(value: number | null | undefined): string {
  const v = formatThd(value);
  return v === NOT_MEASURED ? v : `${v} %`;
}
