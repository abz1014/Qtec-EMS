import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { ask } from '@/shared/api/mock/fixtures/mockup/handlers/testUtil';
import { alarmsHandler } from '@/shared/api/mock/fixtures/mockup/handlers/alarms';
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
  unlockAudio,
  type AudioLike,
} from './AlarmSound';
import { useHeaderAlarmCounts } from './headerCounts';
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
  // The server's AD-B3 counts (GET /alarms/counts); the client does not recount a list.
  const polled = { high: 2, medium: 1, low: 1, info: 1, unacked: 3, shelved: 1 };
  const POLLED = { high: 2, medium: 1, low: 1 };

  it('uses the SSE counts and does not request while the stream is up', async () => {
    const spy = vi.spyOn(api, 'alarmCounts').mockResolvedValue(polled);
    act(() => {
      alarmStore.getState().setSseUp(true);
      alarmStore.getState().setCounts(c(1, 2, 3));
    });
    const { result } = renderHook(() => useHeaderAlarmCounts('s1'), { wrapper: wrap(newQc()) });
    expect(result.current).toEqual({ high: 1, medium: 2, low: 3 });
    await act(async () => {});
    expect(spy).not.toHaveBeenCalled();
  });

  it('falls back to GET /alarms/counts while the stream is down', async () => {
    vi.spyOn(api, 'alarmCounts').mockResolvedValue(polled);
    const { result } = renderHook(() => useHeaderAlarmCounts('s1'), { wrapper: wrap(newQc()) });
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current).toEqual(POLLED));
  });

  it('fixture mode, stream down: the header shows H3 / M2 / L3 (DEV-020)', async () => {
    const fx = (await ask(alarmsHandler, '/alarms/counts', '?siteId=site1'))!.body;
    vi.spyOn(api, 'alarmCounts').mockResolvedValue(fx);
    const { result } = renderHook(() => useHeaderAlarmCounts('site1'), { wrapper: wrap(newQc()) });
    await waitFor(() => expect(result.current).toEqual({ high: 3, medium: 2, low: 3 }));
  });

  it('ignores stale pushed counts when the stream is down', async () => {
    vi.spyOn(api, 'alarmCounts').mockResolvedValue(polled);
    act(() => void alarmStore.getState().setCounts(c(9, 9, 9)));
    const { result } = renderHook(() => useHeaderAlarmCounts('s1'), { wrapper: wrap(newQc()) });
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(result.current).toEqual(POLLED);
  });

  it('polls every 15 s while down and stops once SSE counts are back', async () => {
    const spy = vi.spyOn(api, 'alarmCounts').mockResolvedValue(polled);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    renderHook(() => useHeaderAlarmCounts('s1'), { wrapper: wrap(newQc()) });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(spy).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(14_000);
    });
    expect(spy).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(spy).toHaveBeenCalledTimes(2);
    act(() => {
      alarmStore.getState().setSseUp(true);
      alarmStore.getState().setCounts(c(0, 0, 0));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(spy).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});

describe('useThrottledText', () => {
  it('shows the first change at once, then at most one change per 5 s', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { result, rerender } = renderHook(({ t }) => useThrottledText(t), {
      initialProps: { t: 'a' },
    });
    rerender({ t: 'b' });
    act(() => void vi.advanceTimersByTime(0));
    expect(result.current).toBe('b');
    vi.advanceTimersByTime(1000);
    rerender({ t: 'c' });
    act(() => void vi.advanceTimersByTime(ANNOUNCE_THROTTLE_MS - 1001));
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

  const rig = () => {
    const alarms = createAlarmStore();
    const sound = createSoundStore();
    const play = vi.fn();
    const unlock = vi.fn();
    const stop = startAlarmSound(alarms, sound, play, unlock, document);
    alarms.getState().setSseUp(true);
    return { alarms, sound, play, unlock, stop };
  };

  it('count fallback: plays only when enabled and not muted, never for the first counts', () => {
    const { alarms, sound, play, stop } = rig();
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

  it('does not beep for counts that rose while the stream was down (reconnect)', () => {
    const { alarms, sound, play, stop } = rig();
    sound.getState().enable();
    alarms.getState().setCounts(c(1, 0, 0));
    alarms.getState().setSseUp(false); // dropped
    alarms.getState().setCounts(c(5, 0, 0)); // stale push while down
    alarms.getState().setSseUp(true); // reconnected
    alarms.getState().setCounts(c(6, 0, 0)); // first counts after reconnect
    expect(play).not.toHaveBeenCalled();
    alarms.getState().setCounts(c(7, 0, 0)); // a genuinely new High afterwards
    expect(play).toHaveBeenCalledTimes(1);
    stop();
  });

  it('alarm frames: a High pickup beeps; ack, unshelve, dropout and Low do not; counts then stand down', () => {
    const { alarms, sound, play, stop } = rig();
    sound.getState().enable();
    alarms.getState().setCounts(c(0, 0, 0));
    alarms.getState().noteAlarm('pickup', 'high');
    expect(play).toHaveBeenCalledTimes(1);
    for (const t of ['ack', 'unshelve', 'dropout', 'shelve'])
      alarms.getState().noteAlarm(t, 'high');
    alarms.getState().noteAlarm('pickup', 'low');
    alarms.getState().noteAlarm('pickup', 'medium'); // Medium is opt-in
    expect(play).toHaveBeenCalledTimes(1);
    // frames are flowing, so a count rise (e.g. an unshelve) must not beep on its own
    alarms.getState().setCounts(c(1, 0, 0));
    alarms.getState().setCounts(c(2, 0, 0));
    expect(play).toHaveBeenCalledTimes(1);
    sound.getState().setMedium(true);
    alarms.getState().noteAlarm('pickup', 'medium');
    expect(play).toHaveBeenCalledTimes(2);
    expect(play).toHaveBeenLastCalledWith('medium');
    stop();
  });

  it('the drop-out of a merged W5 demand alarm (rule removed) is silent, and the count falling never sounds (B2.6w)', () => {
    const { alarms, sound, play, stop } = rig();
    sound.getState().enable();
    sound.getState().setMedium(true);
    alarms.getState().setCounts(c(0, 1, 0));
    alarms.getState().noteAlarm('dropout', 'medium'); // the W5 alarm closes with the note "rule removed"
    alarms.getState().setCounts(c(0, 0, 0));
    expect(play).not.toHaveBeenCalled();
    // the document rule then raises its own alarm, and that one is a normal pick-up
    alarms.getState().noteAlarm('pickup', 'medium');
    expect(play).toHaveBeenCalledTimes(1);
    stop();
  });

  it('a shelved or suppressed pickup is silent; a normal High pickup sounds', () => {
    const { alarms, sound, play, stop } = rig();
    sound.getState().enable();
    alarms.getState().setCounts(c(0, 0, 0));
    alarms.getState().noteAlarm('pickup', 'high', { shelvedUntil: Date.now() + 60_000 });
    alarms.getState().noteAlarm('pickup', 'high', { suppressed: true });
    expect(play).not.toHaveBeenCalled();
    alarms.getState().noteAlarm('pickup', 'high', { shelvedUntil: null, suppressed: false });
    expect(play).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenLastCalledWith('high');
    stop();
  });

  it('a pickup frame right after a reconnect does not repeat the old one', () => {
    const { alarms, sound, play, stop } = rig();
    sound.getState().enable();
    alarms.getState().setCounts(c(0, 0, 0));
    alarms.getState().noteAlarm('pickup', 'high');
    expect(play).toHaveBeenCalledTimes(1);
    alarms.getState().setSseUp(false);
    alarms.getState().setSseUp(true); // reconnect: lastAlarm cleared, nothing replays
    alarms.getState().setCounts(c(3, 0, 0));
    expect(play).toHaveBeenCalledTimes(1);
    stop();
  });

  it('info alarms never beep, by frame or by count', () => {
    const { alarms, sound, play, stop } = rig();
    sound.getState().enable();
    sound.getState().setMedium(true);
    alarms.getState().setCounts(c(0, 0, 0));
    alarms.getState().setCounts({ ...c(0, 0, 0), info: 4 });
    alarms.getState().noteAlarm('pickup', 'info');
    expect(play).not.toHaveBeenCalled();
    stop();
  });

  it('unlocks audio in the first pointer or key gesture only while enabled', () => {
    const { sound, unlock, stop } = rig();
    document.dispatchEvent(new Event('pointerdown')); // not enabled: nothing
    expect(unlock).not.toHaveBeenCalled();
    stop();
    const alarms = createAlarmStore();
    const again = createSoundStore();
    again.getState().enable(); // as restored from localStorage after a reload
    const u2 = vi.fn();
    const stop2 = startAlarmSound(alarms, again, vi.fn(), u2, document);
    document.dispatchEvent(new Event('keydown'));
    expect(u2).toHaveBeenCalledTimes(1);
    stop2();
    void sound;
  });

  it('unlockAudio resumes a suspended context', () => {
    const resume = vi.fn().mockResolvedValue(undefined);
    unlockAudio(() => ({ state: 'suspended', resume }) as unknown as AudioLike);
    expect(resume).toHaveBeenCalled();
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
    expect([...highlightedIndexes(items)]).toEqual([0]);
    const swapped = [items[1]!, items[0]!];
    expect([...highlightedIndexes(swapped)]).toEqual([1]);
    // A string compare would rank 'on' above 'lolo' ('o' > 'l'); the numeric rank puts lolo first.
    const withOn = [
      { ruleId: 'r', deviceId: 'd', level: 'on', priority: 'high', active: true },
      { ruleId: 'r', deviceId: 'd', level: 'lolo', priority: 'high', active: true },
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
