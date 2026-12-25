import type { Quality } from "./common";

/* Live (SSE) payloads. */

export interface LiveValue {
  v: number | null;
  q: Quality;
  t: string;
  /** Unit of `v`, sent for energy counters only: it can change while a page is open (unit correction, F-5). */
  u?: string;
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
  u?: string;
}
export interface LiveDeviceState {
  device_id: string;
  online: boolean;
}
