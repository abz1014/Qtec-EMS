import { describe, expect, it } from 'vitest';
import { createLiveStore } from './store';

const t = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();

describe('live store', () => {
  it('applies a snapshot then merges updates', () => {
    const store = createLiveStore();
    store.getState().applySnapshot({
      devices: [
        {
          id: 'a',
          online: true,
          values: { p_total: { v: 10, q: 0, t: t(0) }, freq: { v: 50, q: 0, t: t(0) } },
        },
      ],
    });
    store.getState().applyUpdate({ device_id: 'a', key: 'p_total', v: 12, q: 0, t: t(1) });
    const a = store.getState().devices['a']!;
    expect(a.values['p_total']!.v).toBe(12);
    expect(a.values['freq']!.v).toBe(50); // untouched keys survive
    expect(store.getState().history['a']!.map((p) => p.v)).toEqual([10, 12]);
  });

  it('seedHistory prepends only points older than the live history', () => {
    const store = createLiveStore();
    const base = Date.UTC(2026, 0, 1, 0, 0, 100);
    store
      .getState()
      .applyUpdate({ device_id: 'a', key: 'p_total', v: 5, q: 0, t: new Date(base).toISOString() });
    store.getState().seedHistory('a', [
      { t: base + 1000, v: 99 },
      { t: base - 60_000, v: 3 },
      { t: base - 120_000, v: 2 },
    ]);
    expect(store.getState().history['a']!.map((p) => p.v)).toEqual([2, 3, 5]);
  });

  it('ignores stale (older) updates', () => {
    const store = createLiveStore();
    store.getState().applyUpdate({ device_id: 'a', key: 'p_total', v: 5, q: 0, t: t(10) });
    store.getState().applyUpdate({ device_id: 'a', key: 'p_total', v: 99, q: 0, t: t(5) });
    expect(store.getState().devices['a']!.values['p_total']!.v).toBe(5);
  });

  it('keeps bad-quality values out of history and stores null as null', () => {
    const store = createLiveStore();
    store.getState().applyUpdate({ device_id: 'a', key: 'p_total', v: null, q: 2, t: t(1) });
    store.getState().applyUpdate({ device_id: 'a', key: 'p_total', v: 0, q: 3, t: t(2) });
    expect(store.getState().history['a']).toBeUndefined();
    expect(store.getState().devices['a']!.values['p_total']!.v).toBe(0);
    expect(store.getState().devices['a']!.values['p_total']!.q).toBe(3);
  });

  it('trims history to the 5 minute window', () => {
    const store = createLiveStore();
    for (let s = 0; s <= 400; s += 10) {
      store.getState().applyUpdate({ device_id: 'a', key: 'p_total', v: s, q: 0, t: t(s) });
    }
    const h = store.getState().history['a']!;
    expect(h[h.length - 1]!.t - h[0]!.t).toBeLessThanOrEqual(300_000);
    expect(h.length).toBeLessThan(41);
  });

  it('device event toggles online without dropping values', () => {
    const store = createLiveStore();
    store.getState().applyUpdate({ device_id: 'a', key: 'freq', v: 50, q: 0, t: t(1) });
    store.getState().applyDevice({ device_id: 'a', online: false });
    expect(store.getState().devices['a']).toMatchObject({ online: false });
    expect(store.getState().devices['a']!.values['freq']!.v).toBe(50);
  });

  it('seeds from /overview for the polling fallback', () => {
    const store = createLiveStore();
    store.getState().applyOverview({
      generated_at: t(0),
      devices: [
        {
          id: 'a',
          name: 'A',
          online: true,
          last_seen: t(0),
          today_kwh: 1,
          today_complete: true,
          values: { p_total: { value: 7, quality: 0, time: t(0), unit: 'kW' } },
        },
      ],
    });
    expect(store.getState().devices['a']!.values['p_total']).toEqual({ v: 7, q: 0, t: t(0) });
  });
});
