import type { Overview, OverviewDevice, Quality } from '@/shared/api/types';
import { isDisplayable } from '@/shared/lib/quality';
import type { HistoryPoint, LiveDevice } from '@/shared/live/store';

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

export interface SiteTotals {
  totalKw: number | null;
  todayKwh: number | null;
  /** true when some meter has no today figure or an incomplete day */
  todayPartial: boolean;
  online: number;
  total: number;
  avgHz: number | null;
}

export function computeTotals(rows: MeterRow[]): SiteTotals {
  const live = rows.filter((r) => r.online);
  const kws = live
    .filter((r) => isDisplayable(r.kw.quality, r.kw.value))
    .map((r) => r.kw.value as number);
  const hzs = live
    .filter((r) => isDisplayable(r.hz.quality, r.hz.value))
    .map((r) => r.hz.value as number);
  const kwh = rows.filter((r) => r.todayKwh !== null).map((r) => r.todayKwh as number);
  return {
    totalKw: kws.length ? kws.reduce((a, b) => a + b, 0) : null,
    todayKwh: kwh.length ? kwh.reduce((a, b) => a + b, 0) : null,
    todayPartial: rows.some((r) => r.todayKwh === null || !r.todayComplete),
    online: live.length,
    total: rows.length,
    avgHz: hzs.length ? hzs.reduce((a, b) => a + b, 0) / hzs.length : null,
  };
}

/** Sum per-meter kW histories into one site series (forward-filled onto fixed bins). */
export function sumHistories(histories: HistoryPoint[][], binMs = 5000): HistoryPoint[] {
  const series = histories.filter((h) => h.length > 0);
  if (!series.length) return [];
  const bins = series.map((h) => {
    const m = new Map<number, number>();
    for (const p of h) m.set(Math.floor(p.t / binMs), p.v);
    return m;
  });
  const first = Math.max(...bins.map((m) => Math.min(...m.keys())));
  const last = Math.max(...bins.map((m) => Math.max(...m.keys())));
  const carry: (number | undefined)[] = bins.map(() => undefined);
  const out: HistoryPoint[] = [];
  // prime carry values from before `first`
  bins.forEach((m, i) => {
    const before = [...m.keys()].filter((k) => k <= first).sort((a, b) => a - b);
    if (before.length) carry[i] = m.get(before[before.length - 1]!);
  });
  for (let b = first; b <= last; b++) {
    let sum = 0;
    bins.forEach((m, i) => {
      const v = m.get(b);
      if (v !== undefined) carry[i] = v;
      sum += carry[i] ?? 0;
    });
    out.push({ t: b * binMs, v: sum });
  }
  return out;
}
