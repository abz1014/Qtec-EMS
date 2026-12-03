import {
  ALARM_FALLBACKS,
  ALARM_HYSTERESIS,
  ALARM_KIND_INFO,
  type AlarmRule,
} from '@qtech-ems/contracts';
import type { Observation } from './engine';

export interface LiveReading {
  v: number | null;
  /** 0 = good. */
  q: number;
}
export interface DeviceLive {
  online: boolean;
  values: Record<string, LiveReading>;
}

/** Per-meter reference values from the template tag metadata (same keys the device page uses). */
export interface DeviceRefs {
  nominalV: number | null;
  tolPct: number | null;
  nominalHz: number | null;
  tolHz: number | null;
  pfMin: number | null;
  /** Multiply the p_total reading by this to get kW. */
  kwFactor: number;
}

export const NO_REFS: DeviceRefs = {
  nominalV: null,
  tolPct: null,
  nominalHz: null,
  tolHz: null,
  pfMin: null,
  kwFactor: 1,
};

const PHASE_KEYS: [string, string][] = [
  ['v_an', 'L1'],
  ['v_bn', 'L2'],
  ['v_cn', 'L3'],
];

const good = (r: LiveReading | undefined): number | null =>
  r && r.q === 0 && r.v !== null && Number.isFinite(r.v) ? r.v : null;

type Base = Pick<
  Observation,
  'siteId' | 'kind' | 'deviceId' | 'ruleId' | 'priority' | 'raiseDelayS' | 'clearDelayS'
>;

const baseOf = (siteId: string, deviceId: string, rule: AlarmRule): Base => ({
  siteId,
  kind: rule.kind,
  deviceId,
  ruleId: rule.id,
  priority: rule.priority,
  raiseDelayS: rule.raiseDelayS,
  clearDelayS: rule.clearDelayS,
});

const unknown = (b: Base, tagKey: string | null): Observation => ({
  ...b,
  key: `${b.kind}|${b.deviceId}`,
  status: 'unknown',
  value: null,
  threshold: null,
  unit: ALARM_KIND_INFO[b.kind].unit,
  tagKey,
  direction: b.kind === 'comm_loss' ? 'lost' : 'low',
  detail: {},
});

/** Position against a [lo, hi] band with a hysteresis margin; value furthest outside wins. */
function bandStatus(
  value: number,
  lo: number,
  hi: number,
  margin: number,
): { status: Observation['status']; direction: 'low' | 'high'; threshold: number } {
  if (value < lo) return { status: 'violating', direction: 'low', threshold: lo };
  if (value > hi) return { status: 'violating', direction: 'high', threshold: hi };
  if (value < lo + margin) return { status: 'hold', direction: 'low', threshold: lo };
  if (value > hi - margin) return { status: 'hold', direction: 'high', threshold: hi };
  return { status: 'ok', direction: 'low', threshold: lo };
}

/** The observation of one meter for one rule. `live` undefined = the collector knows nothing of it. */
export function observeDevice(
  siteId: string,
  deviceId: string,
  rule: AlarmRule,
  live: DeviceLive | undefined,
  refs: DeviceRefs,
): Observation {
  const b = baseOf(siteId, deviceId, rule);
  const key = `${b.kind}|${deviceId}`;
  const unit = ALARM_KIND_INFO[rule.kind].unit;
  switch (rule.kind) {
    case 'comm_loss': {
      if (!live) return unknown(b, null);
      return {
        ...b,
        key,
        status: live.online ? 'ok' : 'violating',
        value: null,
        threshold: null,
        unit,
        tagKey: null,
        direction: 'lost',
        detail: {},
      };
    }
    case 'voltage_ln': {
      if (!live?.online) return unknown(b, 'v_an');
      const nominal = rule.params['nominalV'] ?? refs.nominalV ?? ALARM_FALLBACKS.nominalV;
      const tol = rule.params['tolPct'] ?? refs.tolPct ?? ALARM_FALLBACKS.tolPct;
      const lo = nominal * (1 - tol / 100);
      const hi = nominal * (1 + tol / 100);
      const margin = (nominal * ALARM_HYSTERESIS.voltagePct) / 100;
      const phases = PHASE_KEYS.map(([k, label]) => ({ k, label, v: good(live.values[k]) })).filter(
        (p) => p.v !== null,
      ) as { k: string; label: string; v: number }[];
      if (phases.length === 0) {
        const avg = good(live.values['v_ln_avg']);
        if (avg === null) return unknown(b, 'v_ln_avg');
        phases.push({ k: 'v_ln_avg', label: 'average', v: avg });
      }
      // the phase furthest outside the band decides (lowest/highest)
      let pick = phases[0]!;
      let best = { ...bandStatus(pick.v, lo, hi, margin) };
      let worstScore = -Infinity;
      let allOk = true;
      for (const p of phases) {
        const s = bandStatus(p.v, lo, hi, margin);
        if (s.status !== 'ok') allOk = false;
        const score =
          s.status === 'violating' ? 2 + Math.abs(p.v - s.threshold) : s.status === 'hold' ? 1 : 0;
        if (score > worstScore) {
          worstScore = score;
          pick = p;
          best = s;
        }
      }
      return {
        ...b,
        key,
        status: allOk ? 'ok' : best.status,
        value: pick.v,
        threshold: best.threshold,
        unit,
        tagKey: pick.k,
        direction: best.direction,
        detail: { phase: pick.label, nominal, tolPct: tol },
      };
    }
    case 'frequency': {
      const v = live?.online ? good(live.values['freq']) : null;
      if (v === null) return unknown(b, 'freq');
      const nominal = rule.params['nominalHz'] ?? refs.nominalHz ?? ALARM_FALLBACKS.nominalHz;
      const tol = rule.params['tolHz'] ?? refs.tolHz ?? ALARM_FALLBACKS.tolHz;
      const s = bandStatus(v, nominal - tol, nominal + tol, ALARM_HYSTERESIS.hz);
      return {
        ...b,
        key,
        status: s.status,
        value: v,
        threshold: s.threshold,
        unit,
        tagKey: 'freq',
        direction: s.direction,
        detail: { nominal, tolHz: tol },
      };
    }
    case 'power_factor': {
      const raw = live?.online ? good(live.values['pf_total']) : null;
      if (raw === null) return unknown(b, 'pf_total');
      const v = Math.abs(raw);
      const min = rule.params['min'] ?? refs.pfMin ?? ALARM_FALLBACKS.pfMin;
      const status = v < min ? 'violating' : v < min + ALARM_HYSTERESIS.pf ? 'hold' : 'ok';
      return {
        ...b,
        key,
        status,
        value: v,
        threshold: min,
        unit,
        tagKey: 'pf_total',
        direction: 'low',
        detail: { min },
      };
    }
    case 'demand_mdi':
      return unknown(b, null); // site-level: see observeDemand
  }
}

/** Demand as a share of the contract MDI (site-level; `kw` already in kW, null = unknown). */
export function observeDemand(
  siteId: string,
  deviceId: string,
  rule: AlarmRule,
  kw: number | null,
  mdiKw: number | null,
  tagKey: string | null,
): Observation {
  const b = baseOf(siteId, deviceId, rule);
  if (kw === null || mdiKw === null || mdiKw <= 0) return unknown(b, tagKey);
  const limit = rule.params['pct'] ?? ALARM_FALLBACKS.mdiPct;
  const pct = (kw / mdiKw) * 100;
  const status =
    pct > limit ? 'violating' : pct > limit - ALARM_HYSTERESIS.mdiPoints ? 'hold' : 'ok';
  return {
    ...b,
    key: `${b.kind}|${deviceId}`,
    status,
    value: Math.round(pct * 10) / 10,
    threshold: limit,
    unit: '%',
    tagKey,
    direction: 'high',
    detail: { mdiKw, kw: Math.round(kw * 10) / 10 },
  };
}
