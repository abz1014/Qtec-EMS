import {
  DEFAULT_NOT_SET_TEXT,
  resolveLimit,
  type LimitName,
  type SiteLimits,
} from '@qtech-ems/contracts';
import type { DeviceTag } from '@/shared/api/types';
import { fmtSignedPct } from '@/shared/lib/format';
import { usable, type Readings } from './readings';

/** Where a reference value came from. Defaults are always shown as such in the UI. */
export type RefSource = 'device' | 'site' | 'default';

/** Words added after a value that is not the meter's own. */
export const refSourceText = (s: RefSource): string =>
  s === 'default' ? ` (${DEFAULT_NOT_SET_TEXT})` : s === 'site' ? ' (set for this site)' : '';

export interface Ref {
  value: number;
  source: RefSource;
}

export interface Limits {
  /** Line-to-neutral nominal volts. */
  vln: Ref;
  /** Line-to-line nominal volts. */
  vll: Ref;
  /** Allowed voltage deviation, percent (default 10). */
  vTolPct: Ref;
  /** Rated current per phase; null when the device does not declare one. */
  rated: Ref | null;
  freqNominal: Ref;
  freqTol: Ref;
  pfMin: Ref;
  /** Voltage unbalance limit, percent (IEC 61000-2-2 compatibility level: 2). */
  vUnbalanceMax: Ref;
  /** Current unbalance limit, percent. */
  iUnbalanceMax: Ref;
}

function metaNumber(
  tags: readonly DeviceTag[] | undefined,
  keys: string[],
  field: string,
): number | null {
  for (const k of keys) {
    const v = tags?.find((t) => t.key === k)?.meta?.[field];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  }
  return null;
}

/**
 * Reference values come from device/tag metadata (`meta.nominal`, `meta.rated`, ...) when the template
 * provides them, else from the site's "Limits and targets", else from the built-in defaults.
 */
export function deviceLimits(
  tags: readonly DeviceTag[] | undefined,
  site?: Partial<SiteLimits> | null,
): Limits {
  const pick = (name: LimitName, meter: number | null): Ref => {
    const r = resolveLimit(name, site, meter);
    return { value: r.value, source: r.source === 'meter' ? 'device' : r.source };
  };
  const meta = (keys: string[], field: string) => metaNumber(tags, keys, field);
  const rated = meta(['i_a', 'i_b', 'i_c', 'i_avg'], 'rated');
  return {
    vln: pick('vlnNominalV', meta(['v_an', 'v_bn', 'v_cn', 'v_ln_avg'], 'nominal')),
    vll: pick('vllNominalV', meta(['v_ab', 'v_bc', 'v_ca', 'v_ll_avg'], 'nominal')),
    vTolPct: pick('voltageAlarmPct', meta(['v_an', 'v_ln_avg'], 'tolerance_pct')),
    rated: rated === null ? null : { value: rated, source: 'device' },
    freqNominal: pick('freqNominalHz', meta(['freq'], 'nominal')),
    freqTol: pick('freqWarnHz', meta(['freq'], 'tolerance')),
    pfMin: pick('pfAlarmMin', meta(['pf_total'], 'min')),
    vUnbalanceMax: pick('vUnbalanceAlarmPct', meta(['v_unbalance'], 'max')),
    iUnbalanceMax: pick('iUnbalanceAlarmPct', meta(['i_unbalance'], 'max')),
  };
}

export const band = (nominal: number, tolPct: number): [number, number] => [
  nominal - (nominal * tolPct) / 100,
  nominal + (nominal * tolPct) / 100,
];

/** Deviation from nominal in percent; text only when above 2 % (below that it is noise). */
export function deviationText(value: number | null, nominal: number): string | null {
  if (value === null || nominal === 0) return null;
  const pct = ((value - nominal) / nominal) * 100;
  if (Math.abs(pct) <= 2) return null;
  return `${fmtSignedPct(pct).replace('%', ' %')} vs nominal`;
}

export type Status = 'ok' | 'warn' | 'bad';

/** ok inside the band, bad outside. */
export function rangeStatus(value: number | null, lo: number, hi: number): Status | null {
  if (value === null) return null;
  return value < lo || value > hi ? 'bad' : 'ok';
}

export const STATUS_TEXT: Record<Status, string> = {
  ok: 'Within limits',
  warn: 'Near limit',
  bad: 'Outside limits',
};

export function currentStatus(value: number | null, rated: number | null): Status | null {
  if (value === null || rated === null) return null;
  if (value > rated) return 'bad';
  return value > rated * 0.9 ? 'warn' : 'ok';
}

export function pfStatus(pf: number | null, min: number): Status | null {
  return pf === null ? null : Math.abs(pf) < min ? 'bad' : 'ok';
}

export interface PhaseVoltageRow {
  label: string;
  /** Line-to-neutral volts. */
  vln: number | null;
  vlnQ: number;
  /** Line-to-line volts for the pair that starts at this phase. */
  vll: number | null;
  vllQ: number;
  vllPair: string;
  amps: number | null;
  ampsQ: number;
  vlnKey: string;
  ampsKey: string;
}

const PHASES = [
  ['L1', 'v_an', 'v_ab', 'L1-L2', 'i_a'],
  ['L2', 'v_bn', 'v_bc', 'L2-L3', 'i_b'],
  ['L3', 'v_cn', 'v_ca', 'L3-L1', 'i_c'],
] as const;

export function phaseRows(r: Readings): PhaseVoltageRow[] {
  return PHASES.map(([label, vn, vl, pair, ia]) => ({
    label,
    vln: usable(r[vn]),
    vlnQ: r[vn]?.quality ?? 2,
    vll: usable(r[vl]),
    vllQ: r[vl]?.quality ?? 2,
    vllPair: pair,
    amps: usable(r[ia]),
    ampsQ: r[ia]?.quality ?? 2,
    vlnKey: vn,
    ampsKey: ia,
  }));
}

export function average(vals: (number | null)[]): number | null {
  const g = vals.filter((v): v is number => v !== null);
  return g.length ? g.reduce((a, b) => a + b, 0) / g.length : null;
}

/**
 * Min and max of the bucket min/max values of a trend; null when nothing good. The live value is merged in:
 * the stored buckets lag the live reading by up to a bucket, and "max today" must never sit below "now".
 */
export function dayExtremes(
  points: { min: number | null; max: number | null; nGood: number }[] | undefined,
  live: number | null = null,
): { min: number; max: number } | null {
  let min = live !== null && Number.isFinite(live) ? live : Infinity;
  let max = live !== null && Number.isFinite(live) ? live : -Infinity;
  for (const p of points ?? []) {
    if (p.nGood === 0 || p.min === null || p.max === null) continue;
    min = Math.min(min, p.min);
    max = Math.max(max, p.max);
  }
  return Number.isFinite(min) ? { min, max } : null;
}
