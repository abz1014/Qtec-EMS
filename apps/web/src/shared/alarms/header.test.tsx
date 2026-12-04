import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { AlarmAnnunciator } from './AlarmAnnunciator';
import {
  SOUND_ENABLED_KEY,
  SOUND_MUTED_KEY,
  createSoundStore,
  playBeep,
  soundFor,
  soundStore,
  startAlarmSound,
  type AudioLike,
} from './AlarmSound';
import { useHeaderAlarmCounts, useReconnectInvalidation } from './headerCounts';
import { highlightedIndexes, levelRank } from './highlight';
import { countsSentence, worstPriority } from './priorities';
import { alarmStore, createAlarmStore } from './store';
import { ANNOUNCE_THROTTLE_MS, useThrottledText } from './useThrottledText';

vi.mock('@/shared/site', () => ({ useActiveSite: () => ({ siteId: 's1' }) }));

const c = (high: number, medium: number, low: number) => ({
  high,
  medium,
  low,
  info: 0,
  unacked: 0,
  shelved: 0,
});

function wrap(qc: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}
const newQc = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

beforeEach(() => {
  localStorage.clear();
  alarmStore.setState({ counts: null, sseUp: false, lastFrameAt: null });
  soundStore.setState({ enabled: false, muted: false, medium: false });
});
afterEach(() => vi.restoreAllMocks());

describe('useHeaderAlarmCounts', () => {
  const polled = {
    siteId: 's1',
    items: [],
    counts: { high: 4, medium: 5, low: 6, unacknowledged: 1 },
  };

  it('uses the SSE counts and does not request while the stream is up', async () => {
    const spy = vi.spyOn(api, 'alarmsActive').mockResolvedValue(polled);
    act(() => {
      alarmStore.getState().setSseUp(true);
      alarmStore.getState().setCounts(c(1, 2, 3));
    });
    const { result } = renderHook(() => useHeaderAlarmCounts('s1'), { wrapper: wrap(newQc()) });
    expect(result.current).toEqual({ high: 1, medium: 2, low: 3 });
    await act(async () => {});
    expect(spy).not.toHaveBeenCalled();
  });

  it('falls back to GET /alarms/active while the stream is down', async () => {
    vi.spyOn(api, 'alarmsActive').mockResolvedValue(polled);
    const { result } = renderHook(() => useHeaderAlarmCounts('s1'), { wrapper: wrap(newQc()) });
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current).toEqual({ high: 4, medium: 5, low: 6 }));
  });

  it('ignores stale pushed counts when the stream is down', async () => {
    vi.spyOn(api, 'alarmsActive').mockResolvedValue(polled);
    act(() => void alarmStore.getState().setCounts(c(9, 9, 9)));
    const { result } = renderHook(() => useHeaderAlarmCounts('s1'), { wrapper: wrap(newQc()) });
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(result.current).toEqual({ high: 4, medium: 5, low: 6 });
  });

  it('refetches alarm and incident lists when the stream reconnects', async () => {
    vi.spyOn(api, 'alarmsActive').mockResolvedValue(polled);
    const qc = newQc();
    const inv = vi.spyOn(qc, 'invalidateQueries');
    act(() => alarmStore.getState().setSseUp(true)); // first connect: no refetch
    renderHook(() => useHeaderAlarmCounts('s1'), { wrapper: wrap(qc) });
    act(() => alarmStore.getState().setSseUp(false));
    expect(inv).not.toHaveBeenCalled();
    act(() => alarmStore.getState().setSseUp(true));
    expect(inv.mock.calls.map((x) => (x[0] as { queryKey: string[] }).queryKey[0])).toEqual([
      'alarms',
      'incidents',
    ]);
  });
});

describe('useReconnectInvalidation', () => {
  it('does not fire on the first connect, fires on each later reconnect', () => {
    const store = createAlarmStore();
    const fn = vi.fn();
    renderHook(() => useReconnectInvalidation(fn, store));
    act(() => store.getState().setSseUp(true));
    expect(fn).not.toHaveBeenCalled();
    act(() => store.getState().setSseUp(false));
    act(() => store.getState().setSseUp(true));
    act(() => store.getState().setSseUp(false));
    act(() => store.getState().setSseUp(true));
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe('useThrottledText', () => {
  it('shows a change at most once per 5 s', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { result, rerender } = renderHook(({ t }) => useThrottledText(t), {
      initialProps: { t: 'a' },
    });
    vi.advanceTimersByTime(1000);
    rerender({ t: 'b' });
    expect(result.current).toBe('a');
    act(() => void vi.advanceTimersByTime(ANNOUNCE_THROTTLE_MS - 1000));
    expect(result.current).toBe('b');
    rerender({ t: 'c' });
    act(() => void vi.advanceTimersByTime(ANNOUNCE_THROTTLE_MS - 1));
    expect(result.current).toBe('b');
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current).toBe('c');
    vi.useRealTimers();
  });
});

describe('alarm sound', () => {
  it('soundFor: new High, optional new Medium, nothing on the first frame', () => {
    expect(soundFor(null, c(1, 0, 0), true)).toBeNull();
    expect(soundFor(c(0, 0, 0), c(1, 0, 0), false)).toBe('high');
    expect(soundFor(c(1, 0, 0), c(1, 1, 0), false)).toBeNull();
    expect(soundFor(c(1, 0, 0), c(1, 1, 0), true)).toBe('medium');
    expect(soundFor(c(2, 0, 0), c(1, 0, 0), true)).toBeNull();
  });

  it('plays only when enabled and not muted, and never for the first frame', () => {
    const alarms = createAlarmStore();
    const sound = createSoundStore();
    const play = vi.fn();
    const stop = startAlarmSound(alarms, sound, play);
    alarms.getState().setCounts(c(1, 0, 0));
    sound.getState().enable();
    alarms.getState().setCounts(c(1, 0, 0)); // same value, new object
    expect(play).not.toHaveBeenCalled();
    alarms.getState().setCounts(c(2, 0, 0));
    expect(play).toHaveBeenCalledWith('high');
    sound.getState().setMuted(true);
    alarms.getState().setCounts(c(3, 0, 0));
    expect(play).toHaveBeenCalledTimes(1);
    sound.getState().setMuted(false);
    sound.getState().disable();
    alarms.getState().setCounts(c(4, 0, 0));
    expect(play).toHaveBeenCalledTimes(1);
    stop();
  });

  it('is off by default and persists enable and mute in localStorage', () => {
    const s = createSoundStore();
    expect(s.getState().enabled).toBe(false);
    s.getState().enable();
    s.getState().setMuted(true);
    expect(localStorage.getItem(SOUND_ENABLED_KEY)).toBe('1');
    expect(localStorage.getItem(SOUND_MUTED_KEY)).toBe('1');
    const again = createSoundStore();
    expect(again.getState()).toMatchObject({ enabled: true, muted: true });
    again.getState().setMuted(false);
    expect(localStorage.getItem(SOUND_MUTED_KEY)).toBeNull();
  });

  it('playBeep makes two tones and reports false without Web Audio', () => {
    expect(playBeep('high', () => null)).toBe(false);
    const osc = {
      type: '',
      frequency: { value: 0 },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    const gain = {
      gain: { value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      connect: vi.fn(),
    };
    const a: AudioLike = {
      currentTime: 0,
      destination: {},
      createOscillator: () => osc,
      createGain: () => gain,
    };
    expect(playBeep('high', () => a)).toBe(true);
    expect(osc.start).toHaveBeenCalledTimes(2);
    expect(osc.frequency.value).toBe(880);
  });
});

describe('priorities and highlight rank', () => {
  it('worst priority and sentence', () => {
    expect(worstPriority({ high: 0, medium: 2, low: 5 })).toEqual({ key: 'medium', n: 2 });
    expect(worstPriority({ high: 0, medium: 0, low: 0 })).toBeNull();
    expect(countsSentence({ high: 1, medium: 2, low: 3 })).toBe(
      'Active alarms: 1 high, 2 medium, 3 low',
    );
    expect(countsSentence({ high: 0, medium: 0, low: 0 })).toBe('No active alarms');
  });

  it('level rank is numeric: hihi beats hi, lolo beats lo, unknown ranks lowest', () => {
    expect(levelRank('hihi')).toBeGreaterThan(levelRank('hi'));
    expect(levelRank('lolo')).toBeGreaterThan(levelRank('lo'));
    expect(levelRank('hi')).toBeGreaterThan(levelRank('on'));
    expect(levelRank(undefined)).toBe(0);
    const items = [
      { ruleId: 'r', deviceId: 'd', level: 'hihi', priority: 'high', active: true },
      { ruleId: 'r', deviceId: 'd', level: 'hi', priority: 'high', active: true },
    ];
    // a string compare would pick 'hi' (longer string is larger only when the prefix matches: 'hihi' > 'hi')
    expect([...highlightedIndexes(items)]).toEqual([0]);
    const swapped = [items[1]!, items[0]!];
    expect([...highlightedIndexes(swapped)]).toEqual([1]);
    const lo = [
      { ruleId: 'r', deviceId: 'd', level: 'lolo', priority: 'high', active: true },
      { ruleId: 'r', deviceId: 'd', level: 'lo', priority: 'high', active: true },
    ];
    // string compare would pick 'lo' ('lo' < 'lolo' is true, so lolo wins) but 'on' vs 'lolo' would pick 'on'
    const withOn = [
      { ruleId: 'r', deviceId: 'd', level: 'on', priority: 'high', active: true },
      lo[0]!,
    ];
    expect([...highlightedIndexes(withOn)]).toEqual([1]);
  });
});

describe('AlarmAnnunciator', () => {
  it('renders three priority links to Active alarms and a status region', async () => {
    act(() => {
      alarmStore.getState().setSseUp(true);
      alarmStore.getState().setCounts(c(2, 0, 7));
    });
    render(<AlarmAnnunciator />, { wrapper: wrap(newQc()) });
    const links = screen.getAllByRole('link');
    const hrefs = links.map((l) => l.getAttribute('href'));
    expect(hrefs).toEqual([
      '/alarms/active?priority=high',
      '/alarms/active?priority=medium',
      '/alarms/active?priority=low',
      '/alarms/active?priority=high', // phone chip: worst priority
    ]);
    expect(screen.getByLabelText('2 high priority active alarms').textContent).toBe('2');
    expect(screen.getByTestId('alarm-announce').getAttribute('role')).toBe('status');
    expect(screen.getByTestId('alarm-announce').textContent).toBe(
      'Active alarms: 2 high, 0 medium, 7 low',
    );
    expect(screen.getByTestId('alarm-chip-mobile').textContent).toBe('H 2');
  });

  it('shows the mute toggle only once sound is enabled, with aria-pressed', () => {
    render(<AlarmAnnunciator />, { wrapper: wrap(newQc()) });
    expect(screen.queryByRole('button', { name: 'Mute alarm sound' })).toBeNull();
    act(() => soundStore.getState().enable());
    const btn = screen.getByRole('button', { name: 'Mute alarm sound' });
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    act(() => btn.click());
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(localStorage.getItem(SOUND_MUTED_KEY)).toBe('1');
  });
});
