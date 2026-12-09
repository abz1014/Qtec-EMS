import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectLive, type SourceLike } from '../live/connection';
import { createLiveStore } from '../live/store';
import { countAlarmsAd3 } from './counts';
import { parseCountsFrame } from './frames';
import { highlightedIndexes } from './highlight';
import {
  ALARM_POLL_FALLBACK_MS,
  alarmStore,
  createAlarmStore,
  useAlarmCounts,
  useAlarmPollInterval,
} from './store';

class FakeSource implements SourceLike {
  static all: FakeSource[] = [];
  onopen: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  handlers: Record<string, (ev: MessageEvent) => void> = {};
  constructor(readonly url: string) {
    FakeSource.all.push(this);
  }
  addEventListener(type: string, fn: (ev: MessageEvent) => void) {
    this.handlers[type] = fn;
  }
  close() {}
  emit(type: string, data: unknown) {
    this.handlers[type]?.({ data: JSON.stringify(data) } as MessageEvent);
  }
}

const counts = { high: 2, medium: 1, low: 0, info: 3, unacked: 2, shelved: 1 };

beforeEach(() => {
  vi.useFakeTimers();
  FakeSource.all = [];
});
afterEach(() => vi.useRealTimers());

const setup = (onAlarmFrame?: Parameters<typeof connectLive>[0]['onAlarmFrame']) => {
  const store = createLiveStore();
  const alarmStore = createAlarmStore();
  const stop = connectLive({
    store,
    alarmStore,
    onAlarmFrame,
    url: '/x',
    createSource: (u) => new FakeSource(u),
  });
  return { alarmStore, stop, src: () => FakeSource.all[FakeSource.all.length - 1]! };
};

describe('alarm store fed by SSE', () => {
  it('stores counts from an alarm_counts frame and stamps lastFrameAt', () => {
    const { alarmStore, src, stop } = setup();
    src().onopen?.(new Event('open'));
    expect(alarmStore.getState().counts).toBeNull();
    src().emit('alarm_counts', { type: 'alarm_counts', counts });
    expect(alarmStore.getState().counts).toEqual(counts);
    expect(alarmStore.getState().lastFrameAt).not.toBeNull();
    stop();
  });

  it('ignores a malformed counts frame', () => {
    const { alarmStore, src, stop } = setup();
    src().emit('alarm_counts', { type: 'alarm_counts', counts: { high: 'x' } });
    expect(alarmStore.getState().counts).toBeNull();
    stop();
  });

  it('reports alarm and incident frames to the handler (query invalidation)', () => {
    const seen: string[] = [];
    const { alarmStore, src, stop } = setup((kind) => seen.push(kind));
    src().emit('alarm', { type: 'alarm', transition: 'pickup', alarm: { id: 'a' } });
    src().emit('incident', { type: 'incident', incident: { id: 'i' } });
    expect(seen).toEqual(['alarm', 'incident']);
    expect(alarmStore.getState().lastFrameAt).not.toBeNull();
    stop();
  });

  it('calls onReconnect once per recovery, not on the first connect', () => {
    const store = createLiveStore();
    const onReconnect = vi.fn();
    const stop = connectLive({
      store,
      alarmStore: createAlarmStore(),
      onReconnect,
      url: '/x',
      createSource: (u) => new FakeSource(u),
    });
    const src = () => FakeSource.all[FakeSource.all.length - 1]!;
    src().onopen?.(new Event('open'));
    expect(onReconnect).not.toHaveBeenCalled();
    src().onerror?.(new Event('error'));
    vi.advanceTimersByTime(1000);
    src().onopen?.(new Event('open'));
    expect(onReconnect).toHaveBeenCalledTimes(1);
    stop();
  });

  it('tracks SSE up and down for the poll interval', () => {
    const { alarmStore, src, stop } = setup();
    expect(alarmStore.getState().sseUp).toBe(false);
    src().onopen?.(new Event('open'));
    expect(alarmStore.getState().sseUp).toBe(true);
    src().onerror?.(new Event('error'));
    expect(alarmStore.getState().sseUp).toBe(false);
    vi.advanceTimersByTime(1000);
    FakeSource.all[FakeSource.all.length - 1]!.onopen?.(new Event('open'));
    expect(alarmStore.getState().sseUp).toBe(true);
    stop();
    expect(alarmStore.getState().sseUp).toBe(false);
  });

  it('hooks: poll interval is false while SSE is up and 15 s while down; counts follow the store', () => {
    const poll = renderHook(() => useAlarmPollInterval());
    const cnt = renderHook(() => useAlarmCounts());
    expect(poll.result.current).toBe(ALARM_POLL_FALLBACK_MS);
    expect(ALARM_POLL_FALLBACK_MS).toBe(15_000);
    act(() => alarmStore.getState().setSseUp(true));
    expect(poll.result.current).toBe(false);
    act(() => alarmStore.getState().setCounts(counts));
    expect(cnt.result.current).toEqual(counts);
    act(() => alarmStore.getState().setSseUp(false));
    expect(poll.result.current).toBe(ALARM_POLL_FALLBACK_MS);
  });
});

describe('parseCountsFrame', () => {
  it('accepts a frame or bare counts and rejects the rest', () => {
    expect(parseCountsFrame({ type: 'alarm_counts', counts })).toEqual(counts);
    expect(parseCountsFrame(counts)).toEqual(counts);
    expect(parseCountsFrame(null)).toBeNull();
    expect(parseCountsFrame({ counts: { high: 1 } })).toBeNull();
  });
});

describe('countAlarmsAd3', () => {
  const T = Date.parse('2026-12-04T10:00:00Z');
  it('counts active and rtn_unacked, excludes shelved and suppressed, info is its own bucket', () => {
    const c = countAlarmsAd3(
      [
        { priority: 'high', state: 'active' },
        { priority: 'high', state: 'active', acknowledgedAt: 'x' },
        { priority: 'medium', state: 'cleared' }, // rtn_unacked
        { priority: 'medium', state: 'cleared', acknowledgedAt: 'x' }, // normal
        { priority: 'low', state: 'active', shelvedUntil: '2026-12-04T11:00:00Z' },
        { priority: 'low', state: 'active', shelvedUntil: '2026-12-04T09:00:00Z' }, // expired shelve
        { priority: 'high', state: 'active', suppressed: true },
        { priority: 'info', state: 'active' },
      ],
      T,
    );
    expect(c).toEqual({ high: 2, medium: 1, low: 1, info: 1, unacked: 4, shelved: 1 });
  });
});

describe('highlightedIndexes', () => {
  it('highlights only the most severe active level per rule and device', () => {
    const items = [
      { ruleId: 'r', deviceId: 'd', level: 'warning', priority: 'medium', active: true },
      { ruleId: 'r', deviceId: 'd', level: 'critical', priority: 'high', active: true },
      { ruleId: 'r', deviceId: 'e', level: 'warning', priority: 'medium', active: true },
      { ruleId: 'r', deviceId: 'd', level: 'extra', priority: 'high', active: false },
    ];
    expect([...highlightedIndexes(items)].sort()).toEqual([1, 2]);
  });
  it('moves the highlight to the sibling when the higher level drops out', () => {
    const items = [
      { ruleId: 'r', deviceId: 'd', level: 'warning', priority: 'medium', active: true },
      { ruleId: 'r', deviceId: 'd', level: 'critical', priority: 'high', active: false },
    ];
    expect([...highlightedIndexes(items)]).toEqual([0]);
  });
});

describe('noteAlarm silencing (frame flags)', () => {
  const silenced = (flags?: {
    shelvedUntil?: number | string | null;
    suppressed?: boolean | null;
  }) => {
    const s = createAlarmStore();
    s.getState().noteAlarm('pickup', 'high', flags);
    return s.getState().lastAlarm?.silenced;
  };
  it('a suppressed frame is silenced', () => {
    expect(silenced({ suppressed: true, shelvedUntil: null })).toBe(true);
  });
  it('a frame shelved into the future is silenced', () => {
    expect(
      silenced({ shelvedUntil: new Date(Date.now() + 600_000).toISOString(), suppressed: false }),
    ).toBe(true);
  });
  it('a past shelve is not silenced', () => {
    expect(
      silenced({ shelvedUntil: new Date(Date.now() - 600_000).toISOString(), suppressed: false }),
    ).toBe(false);
  });
  it('an unparseable shelve end is not silenced', () => {
    expect(silenced({ shelvedUntil: 'not a date' })).toBe(false);
  });
  it('no flags or null flags are not silenced', () => {
    expect(silenced()).toBe(false);
    expect(silenced({ shelvedUntil: null, suppressed: false })).toBe(false);
  });
});

describe('alarm store per-meter ticks', () => {
  const frame = (id: string, state: string, over: Record<string, unknown> = {}) => ({
    id,
    deviceId: 'dev-a',
    priority: 'high',
    state,
    acknowledgedAt: null,
    ...over,
  });

  it('records a pickup as +1 and a clear plus acknowledge as -1 for the meter', () => {
    const s = createAlarmStore();
    s.getState().noteAlarm('pickup', 'high', frame('a1', 'active'));
    s.getState().noteAlarm('dropout', 'high', frame('a1', 'cleared')); // cleared, unacked: still counted
    s.getState().noteAlarm('ack', 'high', frame('a1', 'cleared', { acknowledgedAt: 'x' }));
    expect(s.getState().ticks.map((t) => [t.alarmId, t.deviceId, t.was, t.counted])).toEqual([
      ['a1', 'dev-a', false, true],
      ['a1', 'dev-a', true, false],
    ]);
  });

  it('an unseen alarm: pickup is new, an ack acted on a counted one, a repeat adds nothing', () => {
    const s = createAlarmStore();
    s.getState().noteAlarm('ack', 'high', frame('b1', 'cleared', { acknowledgedAt: 'x' }));
    s.getState().noteAlarm('pickup', 'high', frame('b2', 'active'));
    s.getState().noteAlarm('pickup', 'high', frame('b2', 'active'));
    expect(s.getState().ticks.map((t) => [t.alarmId, t.was, t.counted])).toEqual([
      ['b1', true, false],
      ['b2', false, true],
    ]);
  });

  it('info, shelved and suppressed alarms never count, and a frame without an id is ignored', () => {
    const s = createAlarmStore();
    s.getState().noteAlarm('pickup', 'info', frame('c1', 'active', { priority: 'info' }));
    s.getState().noteAlarm('pickup', 'high', frame('c2', 'active', { suppressed: true }));
    s.getState().noteAlarm('pickup', 'high', { priority: 'high', state: 'active' });
    expect(s.getState().ticks).toEqual([]);
  });

  it('an unseen alarm: shelve leaves the count, unshelve brings it back', () => {
    const s = createAlarmStore();
    s.getState().noteAlarm(
      'shelve',
      'high',
      frame('d1', 'active', { shelvedUntil: Date.now() + 3_600_000 }),
    );
    s.getState().noteAlarm('unshelve', 'high', frame('d2', 'active'));
    s.getState().noteAlarm('unshelve', 'high', frame('d3', 'active', { suppressed: true }));
    expect(s.getState().ticks.map((t) => [t.alarmId, t.was, t.counted])).toEqual([
      ['d1', true, false],
      ['d2', false, true],
    ]);
  });
});
