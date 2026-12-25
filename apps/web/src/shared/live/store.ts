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
  /** Apply a whole tick in one immutable update: the devices map is copied once, not once per value. */
  applyUpdates: (us: readonly LiveUpdate[]) => void;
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
  /** history is already a private copy (batch apply): update it in place instead of copying again */
  owned = false,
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
  if (owned) {
    history[id] = next;
    return history;
  }
  return { ...history, [id]: next };
}

type SetState = (fn: (s: LiveState) => Partial<LiveState> | LiveState) => void;

/**
 * Sequential semantics (stale samples never overwrite newer ones, bad quality stays out of history),
 * applied to private copies and committed with a single set(). Only the devices that received a value get
 * a new object, so selectors on untouched devices keep their reference and do not re-render.
 */
function applyBatch(set: SetState, updates: readonly LiveUpdate[]) {
  if (!updates.length) return;
  set((s) => {
    let devices: Record<string, LiveDevice> | null = null;
    let history = s.history;
    let historyCopied = false;
    const ownValues = new Set<string>();
    let changed = false;
    for (const u of updates) {
      const value: LiveValue = { v: u.v, q: u.q, t: u.t, ...(u.u ? { u: u.u } : {}) };
      const base = devices ?? s.devices;
      const cur = base[u.device_id] ?? { online: true, values: {} };
      const prev = cur.values[u.key];
      if (u.key === HISTORY_KEY) {
        const before = history[u.device_id];
        const next = pushHistory(history, u.device_id, value, historyCopied);
        if (next !== history || next[u.device_id] !== before) {
          history = next;
          historyCopied = true;
          changed = true;
        }
      }
      // never let an older sample overwrite a newer one (it may still have extended history above)
      if (prev && Date.parse(prev.t) > Date.parse(u.t)) continue;
      if (!devices) devices = { ...s.devices };
      let dev = devices[u.device_id];
      if (!dev || !ownValues.has(u.device_id)) {
        dev = { ...cur, values: { ...cur.values } };
        devices[u.device_id] = dev;
        ownValues.add(u.device_id);
      }
      dev.values[u.key] = value;
      changed = true;
    }
    if (!changed) return s;
    return devices ? { devices, history, lastEventAt: Date.now() } : { history };
  });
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

    applyUpdate: (u) => applyBatch(set, [u]),
    applyUpdates: (us) => applyBatch(set, us),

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
            // energy units (Wh, VARh, VAh) travel with the value, as on the live stream
            const u = v.unit?.endsWith('h') ? { u: v.unit } : {};
            values[k] = { v: v.value, q: v.quality, t: v.time, ...u };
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
