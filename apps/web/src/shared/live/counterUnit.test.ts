import { describe, expect, it } from 'vitest';
import { counterToK, mergeReadings } from '@/features/diagrams/device/readings';
import type { DeviceLatest, Overview } from '@/shared/api/types';
import { mergeLiveOverview } from './meterRows';
import { createLiveStore } from './store';

/**
 * F-5: the collector starts saving a kWh counter in Wh while a page is open. The page still holds /latest with the old
 * unit; the unit that travels with the live value is the one to read it in (1,020 kWh, never 1,020,000).
 */
describe('unit of a live counter', () => {
  const t0 = '2026-12-02T10:00:00Z';
  const t1 = '2026-12-02T10:01:00Z';
  const latest: DeviceLatest = {
    device_id: 'a',
    values: [{ key: 'e_act_del', value: 1000, quality: 0, time: t0, unit: 'kWh' }],
  };
  const released = () => {
    const store = createLiveStore();
    const u = { device_id: 'a', key: 'e_act_del' };
    store.getState().applyUpdate({ ...u, v: null, q: 4, t: t0 });
    store.getState().applyUpdate({ ...u, v: 1_020_000, q: 0, t: t1, u: 'Wh' });
    return store.getState().devices['a']!;
  };

  it('meter page: the live unit wins over the unit fetched earlier', () => {
    const r = mergeReadings(latest, released())['e_act_del']!;
    expect(r.unit).toBe('Wh');
    expect(counterToK(r)).toBe(1020);
  });

  it('dashboards: the same in the merged overview', () => {
    const ov = {
      generated_at: t0,
      devices: [
        {
          id: 'a',
          name: 'A',
          online: true,
          last_seen: t0,
          today_kwh: null,
          today_complete: false,
          values: { e_act_del: { value: 1000, quality: 0, time: t0, unit: 'kWh' } },
        },
      ],
    } satisfies Overview;
    const merged = mergeLiveOverview(ov, { a: released() });
    expect(merged.devices[0]!.values['e_act_del']).toMatchObject({ value: 1_020_000, unit: 'Wh' });
  });

  it('page load and reconnect: the snapshot keeps the unit', () => {
    const store = createLiveStore();
    const values = { e_act_del: { v: 1_020_000, q: 0 as const, t: t1, u: 'Wh' } };
    store.getState().applySnapshot({ devices: [{ id: 'a', online: true, values }] });
    expect(counterToK(mergeReadings(latest, store.getState().devices['a'])['e_act_del'])).toBe(
      1020,
    );
  });

  it('polling fallback: the /overview unit travels with the value', () => {
    const store = createLiveStore();
    const device = { id: 'a', name: 'A', online: true, last_seen: t1 };
    store.getState().applyOverview({
      generated_at: t1,
      devices: [
        {
          ...device,
          today_kwh: null,
          today_complete: false,
          values: { e_act_del: { value: 1_020_000, quality: 0, time: t1, unit: 'Wh' } },
        },
      ],
    });
    expect(counterToK(mergeReadings(latest, store.getState().devices['a'])['e_act_del'])).toBe(
      1020,
    );
  });

  it('a value without a unit keeps the fetched one', () => {
    const live = { online: true, values: { e_act_del: { v: 1020, q: 0 as const, t: t1 } } };
    expect(counterToK(mergeReadings(latest, live)['e_act_del'])).toBe(1020);
  });
});
