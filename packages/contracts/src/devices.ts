import type { Quality } from "./common";

/** Template tag keys used by the UI. Open-ended: other templates may add keys. */
export type TagKey =
  | "i_a"
  | "i_b"
  | "i_c"
  | "i_n"
  | "i_avg"
  | "v_ab"
  | "v_bc"
  | "v_ca"
  | "v_ll_avg"
  | "v_an"
  | "v_bn"
  | "v_cn"
  | "v_ln_avg"
  | "p_a"
  | "p_b"
  | "p_c"
  | "p_total"
  | "q_total"
  | "s_total"
  | "pf_total"
  | "pf_total_lead"
  | "freq"
  | "e_act_del"
  | "e_act_rec"
  | "e_react_del"
  | "e_react_rec"
  | "e_app_del"
  | "e_app_rec"
  | "e_app_sum"
  | "e_app_net"
  | "p_dmd_present"
  | "p_dmd_peak"
  | "thd_v_ab"
  | "thd_v_bc"
  | "thd_v_ca"
  | "thd_v_ll"
  | "thd_v_ln"
  | "thd_v_an"
  | "thd_v_bn"
  | "thd_v_cn"
  | "thd_i_a"
  | "thd_i_b"
  | "thd_i_c"
  | "thd_i_n";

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
  /** When a retired meter was retired (ISO); null/absent = not retired, or retired with no known date (C-4, OD-05). */
  retired_at?: string | null;
}

/** GET /api/v1/devices/:id/tags (one entry per configured tag). */
export interface DeviceTag {
  key: string;
  unit: string | null;
  is_counter: boolean;
  meta?: Record<string, unknown>;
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
  resolution: "1m" | "1h" | "1d";
  points: TrendPoint[];
}
