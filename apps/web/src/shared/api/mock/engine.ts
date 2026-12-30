import type {
  Device,
  DeviceTag,
  DeviceLatest,
  LatestValue,
  LiveSnapshot,
  LiveUpdate,
  Overview,
  OverviewDevice,
  Trend,
  TrendPoint,
} from '../types';
import { PLANT, PLANT_VOLTS_LL, type PlantMeter } from './plants';
import { BASE_KW, WORKSHOP_LOST_HOUR, lastOccurrence, todayKwh } from './series';

/** Simulated PM5500 meters. Development tool only (VITE_MOCK=1); nothing outside this folder imports it. */
interface Sim {
  device: Device;
  baseKw: number;
  phase: number;
  pf: number;
  lead: boolean;
  online: boolean;
  offlineSince: number | null;
}

const now = () => Date.now();

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const PKT = 5 * HOUR_MS; // Asia/Karachi, no DST

/** Start of the Karachi day containing `at`, as a UTC instant. */
const pktMidnight = (at: number) => Math.floor((at + PKT) / DAY_MS) * DAY_MS - PKT;

export { lastOccurrence };

/** Workshop (unit 13) stopped answering at this fixed time of day (06:55 PKT). */
/** A short site-wide gateway outage that the online meters share: 08:00 to 08:40 PKT, most recent finished one. */
export function gatewayOutage(at = now()): { start: number; end: number } {
  const dur = 40 * 60_000;
  let start = pktMidnight(at) + 8 * HOUR_MS;
  if (start + dur > at) start -= DAY_MS; // not finished yet: the previous day's, so it never moves under a reload
  return { start, end: start + dur };
}

/** Time the meter last produced a good sample while it is offline; null when it is online. */
export function offlineSinceOf(deviceId: string, at = now()): number | null {
  const s = sims.find((x) => x.device.id === deviceId);
  return s && !s.online ? lastOccurrence(WORKSHOP_LOST_HOUR, at) : null;
}

function mk(n: number, name: string, baseKw: number, pf: number, online = true): Sim {
  return {
    device: {
      id: `mtr-${n}`,
      name,
      template: 'schneider_pm5500',
      unit_id: n,
      connection: 'mock-gw',
      enabled: true,
    },
    baseKw,
    phase: n * 1.7,
    pf,
    lead: false,
    online,
    offlineSince: online ? null : lastOccurrence(WORKSHOP_LOST_HOUR),
  };
}

const plantSim = (m: PlantMeter): Sim => ({
  ...mk(m.unit, m.name, m.kw, m.pf, m.online),
  lead: m.lead,
});

const sims: Sim[] = PLANT
  ? PLANT.meters.map(plantSim)
  : [
      mk(10, 'Main Incomer', BASE_KW[10]!, 0.96),
      mk(11, 'Compressor Room', BASE_KW[11]!, 0.89),
      mk(12, 'HVAC Plant', BASE_KW[12]!, 0.93),
      mk(13, 'Workshop', BASE_KW[13]!, 0.91, false),
    ];

/**
 * Daily load shape (0.5..1.0): one series for live readings and history, so a live value is never
 * outside the stored min/max and every "peak" is computed from the same data the live value comes from.
 */
export function dayShape(at: number): number {
  const p = new Date(at + 5 * 3600_000);
  const hr = p.getUTCHours() + p.getUTCMinutes() / 60;
  return 0.75 + 0.25 * Math.sin(((hr - 6) / 24) * 2 * Math.PI);
}

/** Demo faults pushed onto a meter's live voltage (?mockFault=undervoltage:mtr-10 or the Alarms demo panel). */
export type MockFault = 'undervoltage' | 'overvoltage';
const faults = new Map<string, MockFault>();
export const FAULT_VOLTS: Record<MockFault, number> = { undervoltage: -36, overvoltage: 32 };

export function setFault(deviceId: string, fault: MockFault | null): void {
  if (fault === null) faults.delete(deviceId);
  else faults.set(deviceId, fault);
}
export const getFaults = (): Record<string, MockFault> => Object.fromEntries(faults);

/** Demo/e2e switch: a meter stops (or resumes) answering. Its last good sample is the moment it stopped. */
export function setOnline(deviceId: string, online: boolean): void {
  const s = sims.find((x) => x.device.id === deviceId);
  if (!s) return;
  s.online = online;
  s.offlineSince = online ? null : now() - 1000;
}

/**
 * Deterministic per-second jitter in 0..1. History is rebuilt on every request, so a random jitter made the
 * same minute read differently each time (and a period's peak could disagree with the day's peak).
 */
function noise(at: number, salt: number): number {
  const x = Math.sin(Math.floor(at / 1000) * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

export function sample(s: Sim, at = now()): Record<string, number> {
  const t = at / 1000;
  // a practice plant holds its figures (within 0.5 %, and 0 stays 0): no daily shape
  const kw = PLANT
    ? s.baseKw * (1 + 0.003 * Math.sin(t / 310 + s.phase) + (noise(at, 1) - 0.5) * 0.002)
    : s.baseKw *
      dayShape(at) *
      (1 +
        0.05 * Math.sin(t / 1100 + s.phase) +
        0.012 * Math.sin(t / 310 + s.phase * 2) +
        (noise(at, 1) - 0.5) * 0.004);
  const fault = faults.get(s.device.id);
  // a fault only shapes the live readings and the last minute of history, never older stored data
  const faultV = fault && at > now() - 60_000 ? FAULT_VOLTS[fault] : 0;
  const v =
    (PLANT ? PLANT_VOLTS_LL / Math.sqrt(3) : 230) +
    faultV +
    (PLANT ? 0.3 : 1.6) * Math.sin(t / 900 + s.phase) +
    (noise(at, 2) - 0.5) * 0.15;
  // power factor sags a little at light load (capacitors/reactive share), like a real plant
  const pf = PLANT
    ? s.pf
    : Math.min(0.995, s.pf + 0.012 * Math.sin(t / 1700 + s.phase) + (dayShape(at) - 0.75) * 0.1);
  const iAvg = (kw * 1000) / (3 * v * pf);
  // slightly unbalanced phases that drift through the day (a few percent on current, under 1 % on voltage)
  const k = [
    1.04 + 0.025 * Math.sin(t / 1800 + s.phase),
    0.97 + 0.02 * Math.sin(t / 2400 + s.phase * 1.3),
    0.99 + 0.02 * Math.sin(t / 2100 + s.phase * 0.7),
  ];
  const dv = [0.9, -1.4, 0.5].map((d, i) => d * (1.4 + Math.sin(t / 3000 + s.phase + i)));
  const out: Record<string, number> = {
    p_total: kw,
    q_total: kw * Math.tan(Math.acos(pf)),
    s_total: kw / pf,
    p_dmd_present: kw * 0.97,
    p_dmd_peak: s.baseKw * 1.12,
    v_ln_avg: v,
    v_ll_avg: v * Math.sqrt(3),
    i_avg: iAvg,
    i_n: iAvg * 0.06,
    pf_total: pf,
    pf_total_lead: s.lead ? 1 : 0,
    freq:
      50 +
      0.05 * Math.sin(t / 420) +
      0.08 * Math.sin(t / 1500 + s.phase) +
      (noise(at, 3) - 0.5) * 0.02,
    // lifetime counter: 45 days of this meter's energy before today, so it always exceeds any trend window
    e_act_del: (todayKwh(s.device.unit_id) + s.baseKw * 0.8 * 24 * 45) * 1000,
    e_act_rec: 3_200 * (s.device.unit_id - 9),
    e_react_del: (todayKwh(s.device.unit_id) + s.baseKw * 0.8 * 24 * 45) * 300,
    e_react_rec: 1_100 * (s.device.unit_id - 9),
    // apparent energy import (VAh): real energy over the load power factor
    e_app_del: ((todayKwh(s.device.unit_id) + s.baseKw * 0.8 * 24 * 45) * 1000) / 0.93,
    e_app_rec: 3_500 * (s.device.unit_id - 9),
  };
  out['e_app_sum'] = out['e_app_del']! + out['e_app_rec']!;
  out['e_app_net'] = out['e_app_del']! - out['e_app_rec']!;
  (['a', 'b', 'c'] as const).forEach((p, i) => {
    out[`p_${p}`] = (kw / 3) * k[i]!;
    out[`i_${p}`] = iAvg * k[i]!;
    out[`v_${p}n`] = v + dv[i]!;
    // THD in percent: voltage 1.5..4, current 5..25 (current distortion rises with load, as emssim does)
    const thdV = 2.75 + 1.1 * Math.sin(t / 2600 + s.phase + i * 2.1);
    out[`thd_v_${p}n`] = thdV;
    out[`thd_v_${p === 'a' ? 'ab' : p === 'b' ? 'bc' : 'ca'}`] = thdV * 0.9 + 0.25;
    out[`thd_i_${p}`] = Math.min(
      25,
      Math.max(
        5,
        5 +
          16 * Math.min(Math.max(dayShape(at) / 1.1, 0), 1) +
          2 * Math.sin(t / 1900 + s.phase * 1.7 + i * 2.1),
      ),
    );
  });
  out['thd_v_ln'] = (out['thd_v_an']! + out['thd_v_bn']! + out['thd_v_cn']!) / 3;
  out['thd_v_ll'] = (out['thd_v_ab']! + out['thd_v_bc']! + out['thd_v_ca']!) / 3;
  out['thd_i_n'] = out['thd_i_a']! * 0.4;
  out['v_ab'] = (out['v_an']! + out['v_bn']!) * 0.866;
  out['v_bc'] = (out['v_bn']! + out['v_cn']!) * 0.866;
  out['v_ca'] = (out['v_cn']! + out['v_an']!) * 0.866;
  return out;
}

const UNIT: Record<string, string | null> = {
  p_total: 'kW',
  p_a: 'kW',
  p_b: 'kW',
  p_c: 'kW',
  q_total: 'kVAR',
  s_total: 'kVA',
  p_dmd_present: 'kW',
  p_dmd_peak: 'kW',
  v_an: 'V',
  v_bn: 'V',
  v_cn: 'V',
  v_ln_avg: 'V',
  v_ab: 'V',
  v_bc: 'V',
  v_ca: 'V',
  v_ll_avg: 'V',
  i_a: 'A',
  i_b: 'A',
  i_c: 'A',
  i_n: 'A',
  i_avg: 'A',
  pf_total: null,
  pf_total_lead: null,
  freq: 'Hz',
  e_act_del: 'Wh',
  e_act_rec: 'Wh',
  e_react_del: 'VARh',
  e_react_rec: 'VARh',
  e_app_del: 'VAh',
  e_app_rec: 'VAh',
  e_app_sum: 'VAh',
  e_app_net: 'VAh',
  thd_v_an: '%',
  thd_v_ab: '%',
  thd_v_bc: '%',
  thd_v_ca: '%',
  thd_v_ll: '%',
  thd_v_ln: '%',
  thd_i_n: '%',
  thd_v_bn: '%',
  thd_v_cn: '%',
  thd_i_a: '%',
  thd_i_b: '%',
  thd_i_c: '%',
};

export const listDevices = (): Device[] => sims.map((s) => s.device);

function ovDevice(s: Sim): OverviewDevice {
  const iso = new Date().toISOString();
  const vals = s.online ? sample(s) : null;
  const values: OverviewDevice['values'] = {};
  for (const k of Object.keys(UNIT)) {
    values[k] = {
      value: vals ? vals[k]! : null,
      quality: s.online ? 0 : 2,
      time: iso,
      unit: UNIT[k] ?? null,
    };
  }
  return {
    id: s.device.id,
    name: s.device.name,
    online: s.online,
    // offline: the fixed instant it stopped answering (same on every request and every page)
    last_seen: s.online
      ? iso
      : s.offlineSince === null
        ? null
        : new Date(s.offlineSince).toISOString(),
    values,
    today_kwh:
      s.online || (s.offlineSince ?? 0) > pktMidnight(now()) ? todayKwh(s.device.unit_id) : null,
    today_complete: s.device.id !== 'mtr-12',
  };
}

export const overview = (): Overview => ({
  generated_at: new Date().toISOString(),
  devices: sims.map(ovDevice),
});

export function latest(id: string): DeviceLatest | null {
  const s = sims.find((x) => x.device.id === id);
  if (!s) return null;
  const iso = new Date().toISOString();
  const vals = sample(s);
  const values: LatestValue[] = Object.keys(UNIT).map((key) => ({
    key,
    unit: UNIT[key] ?? null,
    value: s.online ? vals[key]! : null,
    quality: s.online ? 0 : 2,
    time: iso,
  }));
  return { device_id: id, values };
}

export function snapshot(): LiveSnapshot {
  const t = new Date().toISOString();
  return {
    devices: sims.map((s) => {
      const vals = s.online ? sample(s) : null;
      const values: LiveSnapshot['devices'][number]['values'] = {};
      for (const k of Object.keys(UNIT))
        values[k] = { v: vals ? vals[k]! : null, q: s.online ? 0 : 2, t };
      return { id: s.device.id, online: s.online, values };
    }),
  };
}

/** 5 minutes of p_total history so sparklines are populated at connect. */
export function backfill(): LiveUpdate[] {
  const out: LiveUpdate[] = [];
  const end = now();
  for (let at = end - 300_000; at < end; at += 5000) {
    for (const s of sims) {
      if (s.online)
        out.push({
          device_id: s.device.id,
          key: 'p_total',
          v: sample(s, at)['p_total']!,
          q: 0,
          t: new Date(at).toISOString(),
        });
    }
  }
  return out;
}

/** One simulated second of updates. */
export function tick(): LiveUpdate[] {
  const t = new Date().toISOString();
  const out: LiveUpdate[] = [];
  for (const s of sims) {
    if (!s.online) continue;
    const vals = sample(s);
    for (const [key, v] of Object.entries(vals))
      out.push({ device_id: s.device.id, key, v, q: 0, t });
  }
  return out;
}

export function getDevice(id: string): Device | null {
  return sims.find((x) => x.device.id === id)?.device ?? null;
}

export function tags(id: string): DeviceTag[] | null {
  if (!getDevice(id)) return null;
  return Object.keys(UNIT)
    .sort()
    .map((key) => ({ key, unit: UNIT[key] ?? null, is_counter: key.startsWith('e_') }));
}

/**
 * A simulated 40 minute comm outage at a fixed site time (08:00-08:40 PKT, today or yesterday), so every
 * page draws the "no data" band at the same place and it does not drift between reloads.
 */
export function inMockOutage(t: number, at = now()): boolean {
  const g = gatewayOutage(at);
  return t >= g.start && t < g.end;
}

/** Trend with the API's resolution rules (1m up to 2 d, 1h up to 60 d, else 1d) and an outage gap. */
export function trend(
  id: string,
  key: string,
  from: number,
  to: number,
  maxPoints = 600,
): Trend | null {
  const s = sims.find((x) => x.device.id === id);
  if (!s || !(key in UNIT)) return null;
  const span = to - from;
  // like the API: 1m for spans up to 2 d, 1h up to 60 d, else 1d; coarser when it would exceed maxPoints
  const maxPts = maxPoints;
  const order = ['1m', '1h', '1d'] as const;
  const stepOf = { '1m': 60_000, '1h': 3_600_000, '1d': 86_400_000 } as const;
  let ri = span <= 2 * 86_400_000 ? 0 : span <= 60 * 86_400_000 ? 1 : 2;
  while (ri < 2 && span / stepOf[order[ri]!] > maxPts) ri++;
  const resolution = order[ri]!;
  const step = stepOf[resolution];
  const points: TrendPoint[] = [];
  const stride = 1;
  const cutoff = offlineSinceOf(id);
  // daily buckets, and hourly ones over more than 3 days, sample every 10 minutes to keep a year of them cheap
  // (the Annual dashboard reads 24 monthly demand buckets; at 1 minute they kept the page busy for 40 s)
  const subStep = step > 3_600_000 || span > 3 * 86_400_000 ? 600_000 : 60_000;
  for (let t = Math.ceil(from / step) * step; t < to; t += step * stride) {
    // an offline meter has history up to the moment it stopped answering, and nothing after
    const down = (m: number) => inMockOutage(m) || (cutoff !== null && m >= cutoff);
    if (down(t)) {
      points.push({ ts: new Date(t).toISOString(), avg: null, min: null, max: null, nGood: 0 });
      continue;
    }
    // load shape and jitter come from the same series as live readings (see sample/dayShape). A coarser
    // bucket is built from the 1-minute samples inside it, so its max is never below a 1-minute peak.
    const rel = key.startsWith('p_') || key.startsWith('i_') ? 0.085 : 0.03;
    let sum = 0;
    let n = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (let m = t; m < t + step; m += subStep) {
      if (down(m)) continue;
      const v = sample(s, m)[key]!;
      const j = Math.abs(v) * rel;
      sum += v;
      n++;
      lo = Math.min(lo, v - j);
      hi = Math.max(hi, v + j);
    }
    points.push({
      ts: new Date(t).toISOString(),
      avg: sum / n,
      min: lo,
      max: hi,
      nGood: 12,
    });
  }
  return {
    deviceId: id,
    tagKey: key,
    unit: UNIT[key] ?? null,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    resolution,
    points,
  };
}
