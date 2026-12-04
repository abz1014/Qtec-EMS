import { createStore, useStore } from 'zustand';
import { alarmStore as appAlarmStore } from './store';
import type { AlarmState } from './store';
import type { StoreApi } from 'zustand';

/** localStorage keys. Sound is off until the user enables it (browsers need a gesture to allow audio). */
export const SOUND_ENABLED_KEY = 'ems.alarm.sound';
export const SOUND_MUTED_KEY = 'ems.alarm.mute';
export const SOUND_MEDIUM_KEY = 'ems.alarm.sound.medium';

export interface SoundState {
  enabled: boolean;
  muted: boolean;
  /** Also sound for new Medium alarms (default: High only). */
  medium: boolean;
  enable: () => void;
  disable: () => void;
  setMuted: (m: boolean) => void;
  setMedium: (m: boolean) => void;
}

/** Minimal slice of the Web Audio API so tests can substitute it. */
export interface AudioLike {
  state?: string;
  currentTime: number;
  destination: unknown;
  resume?: () => Promise<void>;
  createOscillator: () => {
    type: string;
    frequency: { value: number };
    connect: (n: unknown) => void;
    start: (t?: number) => void;
    stop: (t?: number) => void;
  };
  createGain: () => {
    gain: {
      value: number;
      setValueAtTime: (v: number, t: number) => void;
      exponentialRampToValueAtTime: (v: number, t: number) => void;
    };
    connect: (n: unknown) => void;
  };
}

function read(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}
function write(key: string, on: boolean): void {
  try {
    if (on) localStorage.setItem(key, '1');
    else localStorage.removeItem(key);
  } catch {
    /* storage blocked: the choice lasts for this page only */
  }
}

export function createSoundStore() {
  return createStore<SoundState>()((set) => ({
    enabled: read(SOUND_ENABLED_KEY),
    muted: read(SOUND_MUTED_KEY),
    medium: read(SOUND_MEDIUM_KEY),
    enable: () => {
      unlockAudio(); // inside the user's click
      write(SOUND_ENABLED_KEY, true);
      set({ enabled: true });
    },
    disable: () => {
      write(SOUND_ENABLED_KEY, false);
      set({ enabled: false });
    },
    setMuted: (muted) => {
      write(SOUND_MUTED_KEY, muted);
      set({ muted });
    },
    setMedium: (medium) => {
      write(SOUND_MEDIUM_KEY, medium);
      set({ medium });
    },
  }));
}

export const soundStore = createSoundStore();

export function useAlarmSound<T>(selector: (s: SoundState) => T): T {
  return useStore(soundStore, selector);
}

let ctx: AudioLike | null = null;
function audio(): AudioLike | null {
  if (ctx) return ctx;
  const Ctor =
    typeof window === 'undefined'
      ? undefined
      : ((window as unknown as { AudioContext?: new () => AudioLike }).AudioContext ??
        (window as unknown as { webkitAudioContext?: new () => AudioLike }).webkitAudioContext);
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
  } catch {
    ctx = null;
  }
  return ctx;
}

/** Two short beeps; the pitch tells High (high) from Medium (lower). Returns false if nothing played. */
export function playBeep(
  priority: 'high' | 'medium',
  getAudio: () => AudioLike | null = audio,
): boolean {
  const a = getAudio();
  if (!a) return false;
  if (a.state === 'suspended') void a.resume?.().catch(() => undefined);
  const freq = priority === 'high' ? 880 : 587;
  for (let i = 0; i < 2; i += 1) {
    const t = a.currentTime + i * 0.28;
    const osc = a.createOscillator();
    const g = a.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    osc.connect(g);
    g.connect(a.destination);
    osc.start(t);
    osc.stop(t + 0.24);
  }
  return true;
}

/** What to play for a counts change: a new High, else (if allowed) a new Medium; nothing on the first frame. */
export function soundFor(
  prev: AlarmState['counts'],
  next: AlarmState['counts'],
  medium: boolean,
): 'high' | 'medium' | null {
  if (!prev || !next) return null;
  if (next.high > prev.high) return 'high';
  if (medium && next.medium > prev.medium) return 'medium';
  return null;
}

/**
 * Creates (if needed) and resumes the AudioContext. Browsers only allow that inside a user gesture, so it
 * runs in the "Enable alarm sound" click and on the first pointer or key event after a reload.
 */
export function unlockAudio(getAudio: () => AudioLike | null = audio): void {
  const a = getAudio();
  if (a && a.state === 'suspended') void a.resume?.().catch(() => undefined);
}

/**
 * Starts the listener. A new alarm is a `pickup` `alarm` frame with priority High (Medium if enabled);
 * ack, shelve, unshelve, dropout and the like never sound, nor does a pickup that is shelved or
 * suppressed (AD-B3: only alarms that count in the header may sound; info never does). Only while no `alarm` frame has arrived on
 * this connection does a rise in the pushed High (Medium) count stand in for it. Nothing sounds for the
 * first counts after a (re)connect: the state is forgotten whenever the stream drops, so counts that
 * changed while it was down never beep. Sound must be enabled and not muted.
 * Returns the unsubscribe function.
 */
export function startAlarmSound(
  alarms: StoreApi<AlarmState> = appAlarmStore,
  sound: StoreApi<SoundState> = soundStore,
  play: (p: 'high' | 'medium') => unknown = playBeep,
  unlock: () => void = unlockAudio,
  target: Pick<Document, 'addEventListener' | 'removeEventListener'> | null = typeof document ===
  'undefined'
    ? null
    : document,
): () => void {
  let prev = alarms.getState().sseUp ? alarms.getState().counts : null;
  let seq = alarms.getState().lastAlarm?.seq ?? 0;
  let sawFrame = false;
  let down = !alarms.getState().sseUp;
  // Counts held in the store from before a reconnect are stale; only a newer frame counts.
  let stale = down ? alarms.getState().counts : null;
  const gesture = () => {
    if (sound.getState().enabled) unlock();
  };
  target?.addEventListener('pointerdown', gesture, { once: true });
  target?.addEventListener('keydown', gesture, { once: true });

  const unsub = alarms.subscribe((s) => {
    if (!s.sseUp) {
      down = true;
      prev = null;
      sawFrame = false;
      seq = 0;
      return;
    }
    if (down) {
      down = false;
      stale = s.counts;
      prev = null;
    }
    const st = sound.getState();
    const on = st.enabled && !st.muted;
    const la = s.lastAlarm;
    if (la && la.seq !== seq) {
      seq = la.seq;
      sawFrame = true;
      if (on && la.transition === 'pickup' && !la.silenced) {
        if (la.priority === 'high') play('high');
        else if (la.priority === 'medium' && st.medium) play('medium');
      }
    }
    const next = s.counts;
    if (next === prev || next === stale) return;
    stale = null;
    const which = on && !sawFrame ? soundFor(prev, next, st.medium) : null;
    prev = next;
    if (which) play(which);
  });
  return () => {
    unsub();
    target?.removeEventListener('pointerdown', gesture);
    target?.removeEventListener('keydown', gesture);
  };
}
