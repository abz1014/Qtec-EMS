import { createStore, useStore } from 'zustand';
import type {
  LiveDeviceState,
  LiveSnapshot,
  LiveUpdate,
  LiveValue,
  Overview,
  Quality,
} from '../api/types';

export type LiveStatus = 'connecting' | 'live' | 'down';

export interface LiveDevice {
  online: boolean;
  values: Record<string, LiveValue>;
}

export interface HistoryPoint {
  /** epoch ms */
  t: number;
  v: number;
}

/** Tag whose history is kept for sparklines. */
export const HISTORY_KEY = 'p_total';
export const HISTORY_WINDOW_MS = 5 * 60_000;
const HISTORY_MAX_POINTS = 600;

export interface LiveState {
  status: LiveStatus;
  devices: Record<string, LiveDevice>;
  history: Record<string, HistoryPoint[]>;
  /** epoch ms of the last message of any kind (including ping) */
  lastEventAt: number | null;
  setStatus: (s: LiveStatus) => void;
  touch: (now?: number) => void;
  applySnapshot: (s: LiveSnapshot) => void;
  applyUpdate: (u: LiveUpdate) => void;
  applyDevice: (d: LiveDeviceState) => void;
  /** Polling fallback: seed the store from /overview. */
  applyOverview: (o: Overview) => void;
  /** Prepend backfilled points (older than anything already held) so sparklines are not empty at load. */
  seedHistory: (id: string, points: HistoryPoint[]) => void;
  reset: () => void;
}

function pushHistory(
  history: Record<string, HistoryPoint[]>,
  id: string,
  v: LiveValue,
): Record<string, HistoryPoint[]> {
  if (v.v === null || (v.q !== 0 && v.q !== 1)) return history;
  const t = Date.parse(v.t);
  if (!Number.isFinite(t)) return history;
  const prev = history[id] ?? [];
  const last = prev[prev.length - 1];
  if (last && t <= last.t) return history; // out-of-order or duplicate
  const cutoff = t - HISTORY_WINDOW_MS;
  let next = prev.length ? prev.filter((p) => p.t >= cutoff) : prev;
  next = [...next, { t, v: v.v }];
  if (next.length > HISTORY_MAX_POINTS) next = next.slice(next.length - HISTORY_MAX_POINTS);
  return { ...history, [id]: next };
}

export const createLiveStore = () =>
  createStore<LiveState>()((set) => ({
    status: 'connecting',
    devices: {},
    history: {},
    lastEventAt: null,
    setStatus: (status) => set({ status }),
    touch: (now = Date.now()) => set({ lastEventAt: now }),

    applySnapshot: (snap) =>
      set((s) => {
        const devices = { ...s.devices };
        let history = s.history;
        for (const d of snap.devices) {
          devices[d.id] = { online: d.online, values: { ...d.values } };
          const p = d.values[HISTORY_KEY];
          if (p) history = pushHistory(history, d.id, p);
        }
        return { devices, history, lastEventAt: Date.now() };
      }),

    applyUpdate: (u) =>
      set((s) => {
        const value: LiveValue = { v: u.v, q: u.q, t: u.t };
        const cur = s.devices[u.device_id] ?? { online: true, values: {} };
        const prev = cur.values[u.key];
        const history =
          u.key === HISTORY_KEY ? pushHistory(s.history, u.device_id, value) : s.history;
        // never let an older sample overwrite a newer one (it may still extend history)
        if (prev && Date.parse(prev.t) > Date.parse(u.t))
          return history === s.history ? s : { history };
        const devices = {
          ...s.devices,
          [u.device_id]: { ...cur, values: { ...cur.values, [u.key]: value } },
        };
        return { devices, history, lastEventAt: Date.now() };
      }),

    applyDevice: (d) =>
      set((s) => {
        const cur = s.devices[d.device_id] ?? { online: d.online, values: {} };
        return {
          devices: { ...s.devices, [d.device_id]: { ...cur, online: d.online } },
          lastEventAt: Date.now(),
        };
      }),

    applyOverview: (o) =>
      set((s) => {
        const devices = { ...s.devices };
        for (const d of o.devices) {
          const values: Record<string, LiveValue> = {};
          for (const [k, v] of Object.entries(d.values)) {
            values[k] = { v: v.value, q: v.quality, t: v.time };
          }
          devices[d.id] = { online: d.online, values };
        }
        return { devices };
      }),

    seedHistory: (id, points) =>
      set((s) => {
        const cur = s.history[id] ?? [];
        const firstT = cur.length ? cur[0]!.t : Infinity;
        const cutoff = (cur.length ? cur[cur.length - 1]!.t : Date.now()) - HISTORY_WINDOW_MS;
        const older = points
          .filter((p) => Number.isFinite(p.t) && p.t < firstT && p.t >= cutoff)
          .sort((a, b) => a.t - b.t);
        if (!older.length) return s;
        return { history: { ...s.history, [id]: [...older, ...cur] } };
      }),

    reset: () => set({ status: 'connecting', devices: {}, history: {}, lastEventAt: null }),
  }));

/** App-wide singleton. Tests create their own with createLiveStore(). */
export const liveStore = createLiveStore();

export function useLiveStore<T>(selector: (s: LiveState) => T): T {
  return useStore(liveStore, selector);
}

export type { Quality };
