import type { Overview, OverviewDevice, Quality } from '@/shared/api/types';
import { isDisplayable } from '@/shared/lib/quality';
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
    const lead = read('pf_total_lead');
    return {
      id: d.id,
      name: d.name,
      online,
      lastSeen: d.last_seen,
      kw: read('p_total'),
      vLn: read('v_ln_avg'),
      iAvg: read('i_avg'),
      pf: read('pf_total'),
      pfLead: isDisplayable(lead.quality, lead.value) ? lead.value !== 0 : null,
      hz: read('freq'),
      todayKwh: d.today_kwh,
      todayComplete: d.today_complete,
    };
  });
}
