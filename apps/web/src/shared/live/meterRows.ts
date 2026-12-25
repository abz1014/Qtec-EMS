import type { Overview, OverviewDevice, Quality } from '@/shared/api/types';
import { isDisplayable } from '@/shared/lib/quality';
import { meterStateOf, type MeterState } from './meterState';
import type { LiveDevice } from './store';

export interface Reading {
  value: number | null;
  quality: Quality;
}

export interface MeterRow {
  id: string;
  name: string;
  online: boolean;
  lastSeen: string | null;
  /** The shared meter state; every page reads status from here. */
  state: MeterState;
  kw: Reading;
  vLn: Reading;
  iAvg: Reading;
  pf: Reading;
  pfLead: boolean | null;
  hz: Reading;
  todayKwh: number | null;
  todayComplete: boolean;
}

const MISSING: Reading = { value: null, quality: 2 };

/** Live values (SSE or polled) override the /overview snapshot; an offline meter shows no readings. */
export function buildRows(
  overview: Overview | undefined,
  live: Record<string, LiveDevice | undefined>,
): MeterRow[] {
  return (overview?.devices ?? []).map((d: OverviewDevice) => {
    const l = live[d.id];
    const online = l?.online ?? d.online;
    const read = (key: string): Reading => {
      if (!online) return MISSING;
      const lv = l?.values[key];
      if (lv) return { value: lv.v, quality: lv.q };
      const ov = d.values[key];
      return ov ? { value: ov.value, quality: ov.quality } : MISSING;
    };
    const state = meterStateOf(online, d.last_seen);
    const lead = read('pf_total_lead');
    return {
      id: d.id,
      name: d.name,
      online,
      lastSeen: d.last_seen,
      state,
      kw: read('p_total'),
      vLn: read('v_ln_avg'),
      iAvg: read('i_avg'),
      pf: read('pf_total'),
      pfLead: isDisplayable(lead.quality, lead.value) ? lead.value !== 0 : null,
      hz: read('freq'),
      // a meter that never reported measures nothing: never show energy for it
      todayKwh: state.kind === 'never' ? null : d.today_kwh,
      todayComplete: state.kind === 'never' ? false : d.today_complete,
    };
  });
}

/**
 * The overview with live values merged in: a value the live stream holds replaces the snapshot's, so
 * a gadget reads the same kW as the device cards and the single-line diagram. Pure; keys the stream
 * does not carry keep the snapshot value.
 */
export function mergeLiveOverview(
  overview: Overview,
  live: Record<string, LiveDevice | undefined>,
): Overview {
  let changed = false;
  const devices = overview.devices.map((d) => {
    const l = live[d.id];
    if (!l) return d;
    const values = { ...d.values };
    for (const [key, lv] of Object.entries(l.values)) {
      const prev = values[key];
      values[key] = { value: lv.v, quality: lv.q, time: lv.t, unit: lv.u ?? prev?.unit ?? null };
    }
    changed = true;
    return { ...d, online: l.online, values };
  });
  return changed ? { ...overview, devices } : overview;
}
