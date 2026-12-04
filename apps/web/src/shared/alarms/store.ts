import { createStore, useStore } from 'zustand';
import type { AlarmCountsDto } from '@qtech-ems/contracts';

/** Lists fall back to polling at this interval while the SSE stream is down (AD-B6). */
export const ALARM_POLL_FALLBACK_MS = 15_000;

export interface AlarmState {
  /** Latest H/M/L/info/unacked/shelved counts from an `alarm_counts` frame; null until the first one. */
  counts: AlarmCountsDto | null;
  /** epoch ms of the last alarm, alarm_counts or incident frame. */
  lastFrameAt: number | null;
  /** True while the live SSE stream is connected. */
  sseUp: boolean;
  setCounts: (counts: AlarmCountsDto, now?: number) => void;
  touch: (now?: number) => void;
  setSseUp: (up: boolean) => void;
}

export const createAlarmStore = () =>
  createStore<AlarmState>()((set) => ({
    counts: null,
    lastFrameAt: null,
    sseUp: false,
    setCounts: (counts, now = Date.now()) => set({ counts, lastFrameAt: now }),
    touch: (now = Date.now()) => set({ lastFrameAt: now }),
    setSseUp: (sseUp) => set({ sseUp }),
  }));

/** The app-wide alarm store (fed by `shared/live/connection.ts`). */
export const alarmStore = createAlarmStore();

export function useAlarmStore<T>(selector: (s: AlarmState) => T): T {
  return useStore(alarmStore, selector);
}

/** Latest alarm counts pushed over SSE, or null before the first frame. */
export function useAlarmCounts(): AlarmCountsDto | null {
  return useAlarmStore((s) => s.counts);
}

/** React Query `refetchInterval` for alarm lists: off while SSE is up, 15 s while it is down. */
export function useAlarmPollInterval(): number | false {
  return useAlarmStore((s) => (s.sseUp ? false : ALARM_POLL_FALLBACK_MS));
}
