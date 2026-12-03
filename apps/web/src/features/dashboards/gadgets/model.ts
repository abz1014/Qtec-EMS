/** Pure data mapping shared by the gadgets. Missing data stays null and is never drawn or summed as 0. */
import { siteParts, startOfSiteDay, type PeriodGrain } from '@qtech-ems/contracts';
import { bucketKwh } from '@/features/energy/model';
import type { Energy } from '@/shared/api/types';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number) => String(n).padStart(2, '0');

/** kWh for active energy tags, kVARh for reactive. */
export const energyUnit = (tagKey: string) => (tagKey.includes('react') ? 'kvarh' : 'kWh');

export type DeviceBuckets =
  /** The API returned no series for this device and tag: the meter does not measure it. */
  { measured: false } | { measured: true; values: Array<number | null> };

/** Align one device's series onto the bucket axis (exact bucket starts). */
export function alignEnergy(
  energy: Energy | undefined,
  deviceId: string,
  buckets: number[],
): DeviceBuckets {
  const entry = energy?.tags.find((t) => t.deviceId === deviceId);
  if (!entry) return { measured: false };
  const byTs = new Map(entry.series.map((b) => [Date.parse(b.ts), bucketKwh(b, entry.unit)]));
  return { measured: true, values: buckets.map((t) => byTs.get(t) ?? null) };
}

/**
 * Sum devices per bucket. A device that does not measure the tag is left out; a measuring device with no
 * reading in a bucket makes that bucket null (a partial sum would read as a real, lower number).
 */
export function sumBuckets(devices: DeviceBuckets[], length: number): Array<number | null> {
  const measured = devices.flatMap((d) => (d.measured ? [d.values] : []));
  return Array.from({ length }, (_, i) => {
    if (measured.length === 0) return null;
    let sum = 0;
    for (const v of measured) {
      const x = v[i];
      if (x === null || x === undefined) return null;
      sum += x;
    }
    return sum;
  });
}

/** Sum of the non-null values; null when there is none. */
export function totalOf(values: Array<number | null>): number | null {
  const present = values.filter((v): v is number => v !== null);
  return present.length ? present.reduce((a, b) => a + b, 0) : null;
}

/** Axis label for a bucket start in site time. */
export function bucketAxisLabel(ts: number, grain: PeriodGrain, weekly: boolean): string {
  const p = siteParts(ts);
  if (grain === 'hour') return p2(p.h);
  return weekly ? WEEKDAYS[p.wd]! : `${p.d} ${MONTHS[p.m]}`;
}

export function dayLabel(ts: number): string {
  const p = siteParts(ts);
  return `${WEEKDAYS[p.wd]} ${p.d} ${MONTHS[p.m]}`;
}

export function hhmm(ts: number): string {
  const p = siteParts(ts);
  const m = Math.floor((((ts % HOUR) + HOUR) % HOUR) / 60_000);
  return `${p2(p.h)}:${p2(m)}`;
}

/** [hour 0-23, day index, value] cells for an hour x day heat map; the axis starts at site midnight of `from`. */
export function heatCells(
  buckets: number[],
  values: Array<number | null>,
  from: number,
): { cells: Array<[number, number, number | null]>; days: number[] } {
  const first = startOfSiteDay(from);
  const cells: Array<[number, number, number | null]> = [];
  const days = new Set<number>();
  buckets.forEach((ts, i) => {
    const dayIdx = Math.floor((ts - first) / DAY);
    days.add(dayIdx);
    cells.push([siteParts(ts).h, dayIdx, values[i] ?? null]);
  });
  const sorted = [...days].sort((a, b) => a - b);
  return { cells, days: sorted.map((d) => first + d * DAY) };
}

/** Percentage change; null when the base is missing or zero. */
export function pctChange(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

/** Pointwise sum of series on the same time axis. A timestamp missing (or null) in any series is null. */
export function sumPoints(
  series: Array<Array<[number, number | null]>>,
): Array<[number, number | null]> {
  if (series.length === 0) return [];
  if (series.length === 1) return series[0]!;
  const maps = series.map((s) => new Map(s));
  const times = [...new Set(series.flatMap((s) => s.map((p) => p[0])))].sort((a, b) => a - b);
  return times.map((t) => {
    let sum = 0;
    for (const m of maps) {
      const v = m.get(t);
      if (v === null || v === undefined) return [t, null];
      sum += v;
    }
    return [t, sum];
  });
}

/** Power in kW from a trend value and its unit (W, kW or MW); null for an unknown unit. */
export function toKw(value: number, unit: string | null): number | null {
  if (unit === null || unit === 'kW') return value;
  if (unit === 'W') return value / 1000;
  if (unit === 'MW') return value * 1000;
  return null;
}

/**
 * Says what a "peak" number is. A single meter's peak is the highest reading inside a bucket
 * ("max"); several meters can only be summed from bucket averages ("sum of averages").
 */
export function peakBasisLabel(
  resolution: '1m' | '1h' | '1d',
  kind: 'max' | 'sum_of_averages',
  unit: string,
): string {
  const bucket = resolution === '1m' ? '1-min' : resolution === '1h' ? 'hourly' : 'daily';
  const u = unit ? ` ${unit}` : '';
  if (kind === 'sum_of_averages') return `Peak ${bucket} average${u} (sum of meters)`;
  return resolution === '1m' ? `Peak 1-min${u}` : `Peak reading${u}`;
}

/**
 * The live total over `ids` for one measurement, in `unit`; null unless every id has a good reading in
 * that unit (a partial sum would read as a real, lower load).
 */
export function liveTotal(
  devices: Array<{
    id: string;
    values: Record<
      string,
      { value: number | null; quality: number; unit: string | null } | undefined
    >;
  }>,
  ids: string[],
  key: string,
  unit: string | null,
): number | null {
  if (ids.length === 0) return null;
  let sum = 0;
  for (const id of ids) {
    const v = devices.find((d) => d.id === id)?.values[key];
    if (!v || (v.quality !== 0 && v.quality !== 1) || v.value === null || !Number.isFinite(v.value))
      return null;
    if ((v.unit ?? null) !== (unit ?? null)) return null;
    sum += v.value;
  }
  return sum;
}

/** "3 Dec 00:00" in site time. */
export function dayTime(ts: number): string {
  const p = siteParts(ts);
  return `${p.d} ${MONTHS[p.m]} ${hhmm(ts)}`;
}

/**
 * The absolute range a gadget shows under its title: "27 Nov 00:00 – 3 Dec 11:17 PKT". A range inside one
 * day names the date once ("3 Dec 00:00 – 11:17 PKT").
 */
export function fmtRange(from: number, to: number): string {
  const a = siteParts(from);
  const b = siteParts(to);
  const sameDay = a.y === b.y && a.m === b.m && a.d === b.d;
  return `${dayTime(from)} – ${sameDay ? hhmm(to) : dayTime(to)} PKT`;
}
