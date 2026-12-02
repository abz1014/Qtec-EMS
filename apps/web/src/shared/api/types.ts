/** API shapes. This file is the single source of truth for what the backend returns (see apps/api/openapi.yaml). */

/** 0 good, 1 stale, 2 comm fail, 3 bad value, 4 config error. */
export type Quality = 0 | 1 | 2 | 3 | 4;

/** PM5500 template tag keys used by the UI. Open-ended: other templates may add keys. */
export type TagKey =
  | 'i_a'
  | 'i_b'
  | 'i_c'
  | 'i_n'
  | 'i_avg'
  | 'v_ab'
  | 'v_bc'
  | 'v_ca'
  | 'v_ll_avg'
  | 'v_an'
  | 'v_bn'
  | 'v_cn'
  | 'v_ln_avg'
  | 'p_a'
  | 'p_b'
  | 'p_c'
  | 'p_total'
  | 'q_total'
  | 's_total'
  | 'pf_total'
  | 'pf_total_lead'
  | 'freq'
  | 'e_act_del'
  | 'e_act_rec'
  | 'e_react_del'
  | 'e_react_rec'
  | 'p_dmd_present'
  | 'p_dmd_peak';

export interface OverviewValue {
  value: number | null;
  quality: Quality;
  time: string;
  unit: string | null;
}

export interface OverviewDevice {
  id: string;
  name: string;
  online: boolean;
  last_seen: string | null;
  values: Record<string, OverviewValue>;
  today_kwh: number | null;
  today_complete: boolean;
}

/** GET /api/v1/overview */
export interface Overview {
  generated_at: string;
  devices: OverviewDevice[];
}

export interface LatestValue {
  key: string;
  unit: string | null;
  value: number | null;
  quality: Quality;
  time: string;
}

/** GET /api/v1/devices/:id/latest */
export interface DeviceLatest {
  device_id: string;
  values: LatestValue[];
}

/** GET /api/v1/devices */
export interface Device {
  id: string;
  name: string;
  template: string;
  unit_id: number;
  connection: string;
  enabled: boolean;
}

/** GET /api/v1/health */
export interface Health {
  status: string;
  db: string;
  live: 'up' | 'down';
  version: string;
}

export interface TrendPoint {
  ts: string;
  avg: number | null;
  min: number | null;
  max: number | null;
  nGood: number;
}

/** GET /api/v1/devices/:id/tags/:key/trend */
export interface Trend {
  deviceId: string;
  tagKey: string;
  unit: string | null;
  from: string;
  to: string;
  resolution: '1m' | '1h' | '1d';
  points: TrendPoint[];
}

export type EnergyGrain = 'hour' | 'day' | 'month';

export interface EnergyBucket {
  ts: string;
  energy: string | null;
  energyKwh?: number;
  nOk: number;
  nGap: number;
  nReset: number;
  minutes: number;
  expectedMinutes: number;
  complete: boolean;
}

/** GET /api/v1/energy */
export interface Energy {
  grain: EnergyGrain;
  from: string;
  to: string;
  tags: { deviceId: string; tagKey: string; unit: string | null; series: EnergyBucket[] }[];
}

export interface EventItem {
  id: string;
  time: string;
  deviceId: string | null;
  kind: string;
  detail: Record<string, unknown>;
}

/** GET /api/v1/events */
export interface EventsPage {
  items: EventItem[];
  nextCursor: string | null;
}

export interface ApiErrorBody {
  statusCode: number;
  error: string;
  message: string;
}

/* ---- Live (SSE) ---- */

export interface LiveValue {
  v: number | null;
  q: Quality;
  t: string;
}

export interface LiveSnapshot {
  devices: { id: string; online: boolean; values: Record<string, LiveValue> }[];
}
export interface LiveUpdate {
  device_id: string;
  key: string;
  v: number | null;
  q: Quality;
  t: string;
}
export interface LiveDeviceState {
  device_id: string;
  online: boolean;
}

/** GET /api/v1/devices/:id/tags (one entry per configured tag). */
export interface DeviceTag {
  key: string;
  unit: string | null;
  is_counter: boolean;
  meta?: Record<string, unknown>;
}
