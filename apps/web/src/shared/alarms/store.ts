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
  /** The last `alarm` frame (transition and priority), for the sound; null until one arrives on this connection. */
  lastAlarm: {
    seq: number;
    transition: string;
    priority: string;
    /** Shelved or suppressed (AD-B3): such a pickup never sounds. */
    silenced: boolean;
  } | null;
  noteAlarm: (
    transition: string,
    priority: string,
    flags?: { shelvedUntil?: number | string | null; suppressed?: boolean | null },
  ) => void;
  setCounts: (counts: AlarmCountsDto, now?: number) => void;
  touch: (now?: number) => void;
  setSseUp: (up: boolean) => void;
}

/** Suppressed, or shelved until a time that is still ahead (a past shelve no longer silences). */
function isSilenced(flags?: {
  shelvedUntil?: number | string | null;
  suppressed?: boolean | null;
}): boolean {
  if (flags?.suppressed === true) return true;
  const until = flags?.shelvedUntil;
  if (until === null || until === undefined) return false;
  const t = typeof until === 'number' ? until : Date.parse(until);
  return Number.isNaN(t) ? false : t > Date.now();
}

export const createAlarmStore = () =>
  createStore<AlarmState>()((set) => ({
    counts: null,
    lastFrameAt: null,
    sseUp: false,
    lastAlarm: null,
    noteAlarm: (transition, priority, flags) =>
      set((st) => ({
        lastAlarm: {
          seq: (st.lastAlarm?.seq ?? 0) + 1,
          transition,
          priority,
          silenced: isSilenced(flags),
        },
        lastFrameAt: Date.now(),
      })),
    setCounts: (counts, now = Date.now()) => set({ counts, lastFrameAt: now }),
    touch: (now = Date.now()) => set({ lastFrameAt: now }),
    setSseUp: (sseUp) => set(sseUp ? { sseUp } : { sseUp, lastAlarm: null }),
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
