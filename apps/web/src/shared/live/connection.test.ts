import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectLive, type SourceLike } from './connection';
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
    await Promise.resolve(); // a burst of updates is applied in one microtask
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
    await Promise.resolve();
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
