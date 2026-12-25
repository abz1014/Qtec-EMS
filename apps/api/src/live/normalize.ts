/**
 * Mapping of the collector's /live/stream payload (edge/collector/internal/health) to the
 * browser-facing shapes. Collector tag:
 *   {value, int, int_str, lead, quality: "good"|"stale"|"comm_fail"|"bad_value"|"config_error",
 *    time, age_ms, unit (counters only)}
 * Browser tag: {v, q, t, u?}.
 */
export interface LiveValue {
  v: number | null;
  q: number;
  t: string;
  /** Unit of `v`; the collector sends it for energy counters only. */
  u?: string;
}

export interface UpstreamTag {
  value?: number | null;
  int?: number | null;
  int_str?: string | null;
  quality?: string;
  time?: string;
  unit?: string;
}

export interface UpstreamDevice {
  online?: boolean;
  tags?: Record<string, UpstreamTag>;
}

export interface UpstreamBody {
  devices?: Record<string, UpstreamDevice>;
}

const QUALITY: Record<string, number> = {
  good: 0,
  stale: 1,
  comm_fail: 2,
  bad_value: 3,
  config_error: 4,
};

/** Unknown quality names map to 3 (bad_value) so a client never shows them as good. */
export function mapQuality(name: unknown): number {
  return typeof name === 'string' && name in QUALITY ? QUALITY[name] : 3;
}

function num(x: unknown): number | null {
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
}

/** Analog tags carry `value`; counters carry `int` / `int_str` (int64 as a decimal string). */
export function mapTag(t: UpstreamTag): LiveValue {
  let v = num(t.value);
  if (v === null && typeof t.int_str === 'string' && t.int_str !== '') {
    v = num(Number(t.int_str));
  }
  if (v === null) v = num(t.int);
  const out: LiveValue = {
    v,
    q: mapQuality(t.quality),
    t: typeof t.time === 'string' ? t.time : '',
  };
  if (typeof t.unit === 'string' && t.unit !== '') out.u = t.unit;
  return out;
}
