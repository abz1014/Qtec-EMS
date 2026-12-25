import { createStore, useStore } from 'zustand';
import type { AlarmCountsDto } from '@qtech-ems/contracts';
import { isCountedAd3 } from './counts';

/** Lists fall back to polling at this interval while the SSE stream is down (AD-B6). */
export const ALARM_POLL_FALLBACK_MS = 15_000;

/**
 * One `alarm` frame seen on this connection, reduced to what a per-meter count needs: whether the alarm counted
 * (AD-B3) before and after the frame. Pages that hold a snapshot of per-meter counts (the topology) add
 * `counted - was` for every entry newer than the snapshot, so an alarm frame moves a count without a refetch.
 */
export interface AlarmTick {
  /** epoch ms the frame arrived. */
  at: number;
  alarmId: string;
  deviceId: string | null;
  was: boolean;
  counted: boolean;
}

/** The ticks kept (oldest dropped): a snapshot is at most one poll old, so this is far more than enough. */
export const ALARM_TICK_LIMIT = 300;
/** Alarms whose last counted state is remembered, to tell a pickup from a change. */
const ALARM_STATE_LIMIT = 600;

/** The alarm fields a frame carries that the store reads. */
export interface AlarmFrameFields {
  id?: string;
  deviceId?: string | null;
  priority?: string;
  state?: string;
  acknowledgedAt?: string | null;
  /** `detail.notCounted` keeps a record out of the badges. */
  detail?: Record<string, unknown> | null;
  shelvedUntil?: number | string | null;
  suppressed?: boolean | null;
}

export interface AlarmState {
  /** Latest H/M/L/info/unacked/shelved counts from an `alarm_counts` frame; null until the first one. */
  counts: AlarmCountsDto | null;
  /** epoch ms of the last alarm, alarm_counts or incident frame. */
  lastFrameAt: number | null;
  /** Recent `alarm` frames as per-meter count changes (see `AlarmTick`); oldest first. */
  ticks: AlarmTick[];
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
  noteAlarm: (transition: string, priority: string, flags?: AlarmFrameFields) => void;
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

/**
 * The tick for a frame. An alarm not seen before on this connection has no earlier state: a `pickup` or `unshelve` is new
 * (it did not count), an `ack` or `shelve` acted on a counted one, any other change is taken as not moving the count.
 */
export function tickOf(
  transition: string,
  a: AlarmFrameFields,
  was: boolean | undefined,
  at: number,
): AlarmTick | null {
  if (!a.id || !a.state) return null;
  const counted = isCountedAd3(
    {
      priority: a.priority,
      state: a.state,
      acknowledgedAt: a.acknowledgedAt,
      shelvedUntil:
        typeof a.shelvedUntil === 'number'
          ? new Date(a.shelvedUntil).toISOString()
          : a.shelvedUntil,
      suppressed: a.suppressed ?? undefined,
      detail: a.detail,
    },
    at,
  );
  const before =
    was ??
    (transition === 'pickup' || transition === 'unshelve'
      ? false
      : transition === 'ack' || transition === 'shelve'
        ? true
        : counted);
  return { at, alarmId: a.id, deviceId: a.deviceId ?? null, was: before, counted };
}

export const createAlarmStore = () => {
  const lastCounted = new Map<string, boolean>();
  return createStore<AlarmState>()((set) => ({
    counts: null,
    ticks: [],
    lastFrameAt: null,
    sseUp: false,
    lastAlarm: null,
    noteAlarm: (transition, priority, flags) =>
      set((st) => {
        const at = Date.now();
        const tick = flags ? tickOf(transition, flags, lastCounted.get(flags.id ?? ''), at) : null;
        let ticks = st.ticks;
        if (tick) {
          lastCounted.delete(tick.alarmId);
          lastCounted.set(tick.alarmId, tick.counted);
          if (lastCounted.size > ALARM_STATE_LIMIT)
            lastCounted.delete(lastCounted.keys().next().value as string);
          if (tick.was !== tick.counted) ticks = [...ticks, tick].slice(-ALARM_TICK_LIMIT);
        }
        return {
          ticks,
          lastAlarm: {
            seq: (st.lastAlarm?.seq ?? 0) + 1,
            transition,
            priority,
            silenced: isSilenced(flags),
          },
          lastFrameAt: at,
        };
      }),
    setCounts: (counts, now = Date.now()) => set({ counts, lastFrameAt: now }),
    touch: (now = Date.now()) => set({ lastFrameAt: now }),
    setSseUp: (sseUp) => set(sseUp ? { sseUp } : { sseUp, lastAlarm: null }),
  }));
};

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
