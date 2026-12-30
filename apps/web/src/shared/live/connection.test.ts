import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAlarmStore } from '../alarms/store';
import { connectLive, LIVE_COLLECT_MAX, LIVE_COLLECT_MS, type SourceLike } from './connection';
import { createLiveStore } from './store';

class FakeSource implements SourceLike {
  static all: FakeSource[] = [];
  onopen: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  closed = false;
  handlers: Record<string, (ev: MessageEvent) => void> = {};
  constructor(readonly url: string) {
    FakeSource.all.push(this);
  }
  addEventListener(type: string, fn: (ev: MessageEvent) => void) {
    this.handlers[type] = fn;
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: unknown) {
    this.handlers[type]?.({ data: JSON.stringify(data) } as MessageEvent);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeSource.all = [];
});
afterEach(() => vi.useRealTimers());

const setup = () => {
  const store = createLiveStore();
  const stop = connectLive({ store, url: '/x', createSource: (u) => new FakeSource(u) });
  return { store, stop, src: () => FakeSource.all[FakeSource.all.length - 1]! };
};

describe('connectLive', () => {
  it('goes live on open and merges snapshot + update events', async () => {
    const { store, src, stop } = setup();
    expect(store.getState().status).toBe('connecting');
    src().onopen?.(new Event('open'));
    expect(store.getState().status).toBe('live');
    src().emit('snapshot', {
      devices: [
        { id: 'a', online: true, values: { freq: { v: 50, q: 0, t: '2026-01-01T00:00:00Z' } } },
      ],
    });
    src().emit('update', { device_id: 'a', key: 'freq', v: 49.9, q: 0, t: '2026-01-01T00:00:01Z' });
    await vi.advanceTimersByTimeAsync(200); // values are collected, then applied once
    expect(store.getState().devices['a']!.values['freq']!.v).toBe(49.9);
    stop();
  });

  it('applies a burst of updates in a single store update, in order', async () => {
    const { store, src, stop } = setup();
    src().onopen?.(new Event('open'));
    let notifications = 0;
    store.subscribe(() => notifications++);
    for (let i = 1; i <= 5; i++)
      src().emit('update', {
        device_id: 'a',
        key: 'freq',
        v: 49 + i,
        q: 0,
        t: `2026-01-01T00:00:0${i}Z`,
      });
    expect(notifications).toBe(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(notifications).toBe(1);
    expect(store.getState().devices['a']!.values['freq']!.v).toBe(54);
    stop();
  });

  it('marks down on error and reconnects with backoff', () => {
    const { store, src, stop } = setup();
    src().onopen?.(new Event('open'));
    src().onerror?.(new Event('error'));
    expect(store.getState().status).toBe('down');
    expect(FakeSource.all).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(FakeSource.all).toHaveLength(2);
    src().onerror?.(new Event('error')); // second failure waits 2 s
    vi.advanceTimersByTime(1999);
    expect(FakeSource.all).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeSource.all).toHaveLength(3);
    src().onopen?.(new Event('open'));
    expect(store.getState().status).toBe('live');
    stop();
  });

  it('reconnects when the stream goes silent', () => {
    const { store, src, stop } = setup();
    src().onopen?.(new Event('open'));
    vi.advanceTimersByTime(45_000);
    expect(store.getState().status).toBe('down');
    stop();
  });

  it('ignores malformed payloads and stops cleanly', () => {
    const { store, src, stop } = setup();
    src().handlers['update']?.({ data: '{nope' } as MessageEvent);
    expect(store.getState().devices).toEqual({});
    stop();
    vi.advanceTimersByTime(60_000);
    expect(FakeSource.all).toHaveLength(1);
  });
});

/** Each message arrives in its own turn (microtasks run in between), as over a real EventSource. */
describe('collecting live values before drawing', () => {
  const value = (v: number, key = 'freq') => ({
    device_id: 'a',
    key,
    v,
    q: 0,
    t: new Date(Date.UTC(2026, 0, 1) + v).toISOString(),
  });
  const counts = { high: 1, medium: 0, low: 0, info: 0, unacked: 1, shelved: 0 };

  const live = () => {
    const store = createLiveStore();
    const alarmStore = createAlarmStore();
    const onFrame = vi.fn();
    const stop = connectLive({
      store,
      alarmStore,
      url: '/x',
      createSource: (u) => new FakeSource(u),
      onAlarmFrame: (kind) => onFrame(kind, store.getState().devices['a']?.values['freq']?.v),
    });
    const src = () => FakeSource.all[FakeSource.all.length - 1]!;
    src().onopen?.(new Event('open'));
    let draws = 0;
    store.subscribe((s, prev) => {
      if (s.devices !== prev.devices) draws++;
    });
    const emit = async (type: string, data: unknown) => {
      src().emit(type, data);
      await Promise.resolve();
    };
    const shown = (key = 'freq') => store.getState().devices['a']?.values[key]?.v;
    return { store, alarmStore, onFrame, stop, src, emit, shown, draws: () => draws };
  };

  it('collects for 200 ms, at most 5000 values', () => {
    expect(LIVE_COLLECT_MS).toBe(200);
    expect(LIVE_COLLECT_MAX).toBe(5000);
  });

  it('500 messages one by one within the time are drawn once, ending on the last value', async () => {
    const l = live();
    for (let i = 1; i <= 500; i++) {
      await l.emit('update', value(i));
      if (i % 100 === 0) await vi.advanceTimersByTimeAsync(30);
    }
    await vi.advanceTimersByTimeAsync(200);
    expect(l.draws()).toBe(1);
    expect(l.shown()).toBe(500);
    l.stop();
  });

  it('draws a steady stream about every 200 ms, counted from the first value', async () => {
    const l = live();
    await l.emit('update', value(1));
    await vi.advanceTimersByTimeAsync(199);
    expect(l.shown()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(l.shown()).toBe(1);
    // a value every 50 ms for 2 s: the timer is never restarted by a later value
    for (let i = 2; i <= 41; i++) {
      await l.emit('update', value(i));
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(l.draws()).toBe(11);
    expect(l.shown()).toBe(41);
    l.stop();
  });

  it.each(['alarm', 'incident'] as const)(
    'an %s frame finds the earlier values already stored',
    async (type) => {
      const l = live();
      const seen: unknown[] = [];
      l.alarmStore.subscribe(() => seen.push(l.shown()));
      await l.emit('update', value(7));
      await l.emit(type, {
        type,
        transition: 'pickup',
        alarm: { id: 'x' },
        incident: { id: 'i' },
      });
      expect(l.onFrame).toHaveBeenCalledWith(type, 7);
      expect(seen).toEqual([7]);
      expect(l.draws()).toBe(1);
      l.stop();
    },
  );

  it('alarm_counts find the earlier values already stored', async () => {
    const l = live();
    const seen: unknown[] = [];
    l.alarmStore.subscribe(() => seen.push(l.shown()));
    await l.emit('update', value(7));
    await l.emit('alarm_counts', { type: 'alarm_counts', counts });
    expect(seen).toEqual([7]);
    l.stop();
  });

  it('applies device offline at once, after the earlier values', async () => {
    const l = live();
    const order: unknown[] = [];
    l.store.subscribe((s) => order.push([l.shown(), s.devices['a']?.online]));
    await l.emit('update', value(7));
    await l.emit('device', { device_id: 'a', online: false });
    expect(order).toEqual([
      [7, true],
      [7, false],
    ]);
    l.stop();
  });

  it('applies the earlier values before a ping', async () => {
    const l = live();
    const order: unknown[] = [];
    l.store.subscribe(() => order.push(l.shown()));
    await l.emit('update', value(7));
    await l.emit('ping', {});
    expect(order).toEqual([7, 7]);
    l.stop();
  });

  it('applies the earlier values before a snapshot, which they do not overwrite', async () => {
    const l = live();
    const order: unknown[] = [];
    l.store.subscribe((s, prev) => {
      if (s.devices !== prev.devices) order.push(l.shown());
    });
    await l.emit('update', value(8));
    await l.emit('snapshot', { devices: [{ id: 'a', online: true, values: { freq: value(9) } }] });
    expect(order).toEqual([8, 9]);
    await vi.advanceTimersByTimeAsync(200);
    expect(order).toEqual([8, 9]);
    l.stop();
  });

  it('gives the next value its full 200 ms after an early flush', async () => {
    const l = live();
    await l.emit('update', value(1));
    await vi.advanceTimersByTimeAsync(150);
    await l.emit('ping', {});
    await l.emit('update', value(2));
    await vi.advanceTimersByTimeAsync(199);
    expect(l.shown()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(l.shown()).toBe(2);
    l.stop();
  });

  it('applies collected values before marking the stream down, and nothing later', async () => {
    const l = live();
    const order: unknown[] = [];
    l.store.subscribe((s) => order.push([l.shown(), s.status]));
    await l.emit('update', value(7));
    l.src().onerror?.(new Event('error'));
    expect(order).toEqual([
      [7, 'live'],
      [7, 'down'],
    ]);
    await vi.advanceTimersByTimeAsync(1000); // reconnect
    l.src().onopen?.(new Event('open'));
    await l.emit('snapshot', { devices: [{ id: 'a', online: true, values: { freq: value(20) } }] });
    const draws = l.draws();
    await vi.advanceTimersByTimeAsync(1000);
    expect(l.draws()).toBe(draws);
    expect(l.shown()).toBe(20);
    l.stop();
  });

  it('drops collected values on stop and starts no timer afterwards', async () => {
    const l = live();
    await l.emit('update', value(7));
    l.stop();
    expect(vi.getTimerCount()).toBe(0);
    await l.emit('update', value(8));
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(l.draws()).toBe(0);
  });

  it('applies at once when 5000 values are waiting, losing none and keeping order', async () => {
    const l = live();
    const applied: unknown[] = [];
    const apply = l.store.getState().applyUpdates;
    l.store.setState({
      applyUpdates: (us) => {
        applied.push(...us.map((u) => u.v));
        apply(us);
      },
    });
    for (let i = 1; i < 5000; i++) await l.emit('update', value(i));
    expect(l.draws()).toBe(0);
    await l.emit('update', value(5000));
    expect(l.draws()).toBe(1);
    expect(applied).toEqual(Array.from({ length: 5000 }, (_, i) => i + 1));
    expect(l.shown()).toBe(5000);
    // the next value is collected again, for the full time
    await l.emit('update', value(5001));
    await vi.advanceTimersByTimeAsync(199);
    expect(l.draws()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(l.draws()).toBe(2);
    l.stop();
  });

  it('still calls the stream silent 45 s after the last message', async () => {
    const l = live();
    await vi.advanceTimersByTimeAsync(10_000);
    await l.emit('update', value(7));
    await vi.advanceTimersByTimeAsync(44_999);
    expect(l.store.getState().status).toBe('live');
    await vi.advanceTimersByTimeAsync(1);
    expect(l.store.getState().status).toBe('down');
    l.stop();
  });

  it('keeps both p_total samples of one window in history', async () => {
    const l = live();
    await l.emit('update', value(1, 'p_total'));
    await l.emit('update', value(2, 'p_total'));
    await vi.advanceTimersByTimeAsync(200);
    expect(l.store.getState().history['a']!.map((p) => p.v)).toEqual([1, 2]);
    expect(l.draws()).toBe(1);
    l.stop();
  });
});
