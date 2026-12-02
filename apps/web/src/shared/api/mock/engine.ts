import type {
  Device,
  DeviceLatest,
  LatestValue,
  LiveSnapshot,
  LiveUpdate,
  Overview,
  OverviewDevice,
} from '../types';

/** Simulated PM5500 meters. Development tool only (VITE_MOCK=1); nothing outside this folder imports it. */
interface Sim {
  device: Device;
  baseKw: number;
  phase: number;
  pf: number;
  lead: boolean;
  online: boolean;
  offlineSince: number | null;
  todayKwh: number;
}

const now = () => Date.now();
const hoursSinceMidnightPkt = () => {
  const p = new Date(now() + 5 * 3600_000);
  return p.getUTCHours() + p.getUTCMinutes() / 60;
};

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
    offlineSince: online ? null : now() - 4 * 3600_000 - 17 * 60_000,
    todayKwh: baseKw * hoursSinceMidnightPkt() * 0.8,
  };
}

const sims: Sim[] = [
  mk(10, 'Main Incomer', 412, 0.96),
  mk(11, 'Compressor Room', 138, 0.89),
  mk(12, 'HVAC Plant', 96, 0.93),
  mk(13, 'Workshop', 44, 0.91, false),
];

export function sample(s: Sim, at = now()): Record<string, number> {
  const t = at / 1000;
  const kw =
    s.baseKw *
    (1 +
      0.07 * Math.sin(t / 23 + s.phase) +
      0.012 * Math.sin(t / 5 + s.phase * 2) +
      (Math.random() - 0.5) * 0.004);
  const v = 230 + 1.6 * Math.sin(t / 41 + s.phase) + (Math.random() - 0.5) * 0.4;
  const pf = Math.min(0.995, s.pf + 0.012 * Math.sin(t / 31 + s.phase));
  return {
    p_total: kw,
    v_ln_avg: v,
    i_avg: (kw * 1000) / (3 * v * pf),
    pf_total: pf,
    pf_total_lead: s.lead ? 1 : 0,
    freq: 50 + 0.05 * Math.sin(t / 13) + (Math.random() - 0.5) * 0.02,
  };
}

const UNIT: Record<string, string | null> = {
  p_total: 'kW',
  v_ln_avg: 'V',
  i_avg: 'A',
  pf_total: null,
  pf_total_lead: null,
  freq: 'Hz',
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
    last_seen: s.online ? iso : new Date(s.offlineSince ?? now()).toISOString(),
    values,
    today_kwh: s.todayKwh,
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

/** One simulated second of updates; also accrues today's kWh. */
export function tick(): LiveUpdate[] {
  const t = new Date().toISOString();
  const out: LiveUpdate[] = [];
  for (const s of sims) {
    if (!s.online) continue;
    const vals = sample(s);
    s.todayKwh += vals['p_total']! / 3600;
    for (const [key, v] of Object.entries(vals))
      out.push({ device_id: s.device.id, key, v, q: 0, t });
  }
  return out;
}
