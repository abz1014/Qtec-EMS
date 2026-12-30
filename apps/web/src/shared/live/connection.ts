import { LIVE_URL } from '../api/client';
import type { LiveDeviceState, LiveSnapshot, LiveUpdate } from '../api/types';
import { alarmStore as defaultAlarmStore, type createAlarmStore } from '../alarms/store';
import { parseCountsFrame, type AlarmFrameHandler } from '../alarms/frames';
import type { AlarmFrame } from '@qtech-ems/contracts';
import type { IncidentFrame } from '../alarms/frames';
import type { createLiveStore } from './store';

/** `update` values are collected this long, from the first one, then drawn in one store update. */
export const LIVE_COLLECT_MS = 200;
/** This many collected values are applied at once: bounds memory when a hidden tab slows its timers. */
export const LIVE_COLLECT_MAX = 5000;

/** Minimal EventSource surface so tests (and the mock layer) can substitute it. */
export interface SourceLike {
  addEventListener(type: string, fn: (ev: MessageEvent) => void): void;
  close(): void;
  onopen: ((ev: Event) => void) | null;
  onerror: ((ev: Event) => void) | null;
}

export interface ConnectionOptions {
  store: ReturnType<typeof createLiveStore>;
  url?: string;
  createSource?: (url: string) => SourceLike;
  minDelayMs?: number;
  maxDelayMs?: number;
  /** reconnect if nothing (not even a ping) arrives for this long */
  silenceMs?: number;
  /** Called every time the stream drops (EventSource hides the HTTP status, so the app probes auth here). */
  onFail?: () => void;
  /** Where `alarm_counts` frames and the SSE up/down state go (default: the app-wide alarm store). */
  alarmStore?: ReturnType<typeof createAlarmStore>;
  /** Called for each `alarm` / `incident` frame (the app invalidates its alarm queries here). */
  onAlarmFrame?: AlarmFrameHandler;
  /** Called when the stream is open again after it dropped (not on the first connect). */
  onReconnect?: () => void;
}

/** One shared SSE connection with exponential-backoff reconnect and a silence watchdog. */
export function connectLive(opts: ConnectionOptions): () => void {
  const {
    store,
    url = LIVE_URL,
    createSource = (u) => new EventSource(u) as unknown as SourceLike,
    minDelayMs = 1000,
    maxDelayMs = 15_000,
    silenceMs = 45_000,
    onFail,
    alarmStore = defaultAlarmStore,
    onAlarmFrame,
    onReconnect,
  } = opts;

  let src: SourceLike | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let closed = false;
  let dropped = false;
  let pending: LiveUpdate[] = [];
  let collect: ReturnType<typeof setTimeout> | undefined;

  // Keeps arrival order with every other frame (and with a dropped stream): they all flush first.
  const flush = () => {
    clearTimeout(collect);
    collect = undefined;
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    store.getState().applyUpdates(batch);
  };

  const parse = <T>(ev: MessageEvent): T | null => {
    try {
      return JSON.parse(ev.data as string) as T;
    } catch {
      return null;
    }
  };

  const arm = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => fail(), silenceMs);
  };

  const fail = () => {
    if (closed) return;
    src?.close();
    src = null;
    clearTimeout(watchdog);
    flush();
    store.getState().setStatus('down');
    alarmStore.getState().setSseUp(false);
    dropped = true;
    onFail?.();
    const delay = Math.min(maxDelayMs, minDelayMs * 2 ** attempt);
    attempt += 1;
    retry = setTimeout(open, delay);
  };

  const open = () => {
    if (closed) return;
    store.getState().setStatus(attempt === 0 ? 'connecting' : store.getState().status);
    const s = createSource(url);
    src = s;
    s.onopen = () => {
      attempt = 0;
      store.getState().setStatus('live');
      alarmStore.getState().setSseUp(true);
      arm();
      if (dropped) {
        dropped = false;
        onReconnect?.();
      }
    };
    s.onerror = () => fail();
    s.addEventListener('snapshot', (ev) => {
      flush();
      const d = parse<LiveSnapshot>(ev);
      if (d) store.getState().applySnapshot(d);
      store.getState().setStatus('live');
      alarmStore.getState().setSseUp(true);
      arm();
    });
    s.addEventListener('alarm_counts', (ev) => {
      flush();
      const counts = parseCountsFrame(parse<unknown>(ev));
      if (counts) alarmStore.getState().setCounts(counts);
      arm();
    });
    s.addEventListener('alarm', (ev) => {
      flush();
      const d = parse<AlarmFrame>(ev);
      if (d) {
        alarmStore.getState().noteAlarm(d.transition, d.alarm?.priority ?? '', d.alarm);
        onAlarmFrame?.('alarm', d);
      }
      arm();
    });
    s.addEventListener('incident', (ev) => {
      flush();
      const d = parse<IncidentFrame>(ev);
      if (d) {
        alarmStore.getState().touch();
        onAlarmFrame?.('incident', d);
      }
      arm();
    });
    s.addEventListener('update', (ev) => {
      if (closed) return; // stopped: start no timer
      const d = parse<LiveUpdate>(ev);
      if (d) {
        pending.push(d);
        // The server sends one message per value: collect them, so the page is not redrawn for each one.
        // Later values do not restart the timer, so a steady stream is still drawn every LIVE_COLLECT_MS.
        if (pending.length >= LIVE_COLLECT_MAX) flush();
        else collect ??= setTimeout(flush, LIVE_COLLECT_MS);
      }
      arm();
    });
    s.addEventListener('device', (ev) => {
      flush();
      const d = parse<LiveDeviceState>(ev);
      if (d) store.getState().applyDevice(d);
      arm();
    });
    s.addEventListener('ping', () => {
      flush();
      store.getState().touch();
      arm();
    });
  };

  open();

  return () => {
    closed = true;
    clearTimeout(collect);
    pending = [];
    clearTimeout(retry);
    clearTimeout(watchdog);
    src?.close();
    alarmStore.getState().setSseUp(false);
  };
}
