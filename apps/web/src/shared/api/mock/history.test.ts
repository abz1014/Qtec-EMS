import { describe, expect, it } from 'vitest';
import { overview } from './engine';
import { events } from './history';

describe('mock events', () => {
  it('are newest first across the whole list and across pages', () => {
    const first = events(new URLSearchParams({ limit: '30' }));
    const second = events(new URLSearchParams({ limit: '30', cursor: first.nextCursor ?? '' }));
    const times = [...first.items, ...second.items].map((e) => Date.parse(e.time));
    expect(times.length).toBeGreaterThan(30);
    for (let i = 1; i < times.length; i++) expect(times[i]!).toBeLessThanOrEqual(times[i - 1]!);
  });

  it('are identical on every request (no clock-relative generation) and in the device Logs filter', () => {
    const a = events(new URLSearchParams({ limit: '500' })).items;
    const b = events(new URLSearchParams({ limit: '500' })).items;
    expect(b).toEqual(a);
    for (const id of ['mtr-10', 'mtr-11', 'mtr-12', 'mtr-13']) {
      const logs = events(new URLSearchParams({ limit: '500', deviceId: id })).items;
      expect(logs).toEqual(a.filter((e) => e.deviceId === id));
    }
  });

  it('are plausible: no restart storms, a handful of service events in months', () => {
    const items = events(new URLSearchParams({ limit: '500' })).items;
    const restarts = items.filter((e) =>
      ['service_start', 'service_stop', 'watchdog_restart'].includes(e.kind),
    );
    expect(restarts.length).toBeLessThanOrEqual(7);
    expect(items.some((e) => e.kind === 'watchdog_restart')).toBe(false);
    const last24h = items.filter((e) => Date.now() - Date.parse(e.time) < 86_400_000);
    expect(last24h.length).toBeLessThanOrEqual(12);
  });
});

describe('mock meter state', () => {
  const workshop = () => overview().devices.find((d) => d.id === 'mtr-13')!;

  it('keeps the offline since-time fixed and puts the same instant in Events and Logs', () => {
    const w = workshop();
    expect(w.online).toBe(false);
    expect(workshop().last_seen).toBe(w.last_seen);
    const lost = events(new URLSearchParams({ deviceId: 'mtr-13', kind: 'comm_fail' })).items;
    expect(lost).toHaveLength(1);
    expect(Date.parse(lost[0]!.time)).toBe(Date.parse(w.last_seen!));
    // no later "back online" for a meter that is still down
    expect(events(new URLSearchParams({ deviceId: 'mtr-13' })).items[0]!.kind).toBe('comm_fail');
  });

  it('never reports energy for a meter that has no readings at all', () => {
    for (const d of overview().devices) if (d.last_seen === null) expect(d.today_kwh).toBeNull();
  });

  it('keeps lifetime counters above 30 days of energy', () => {
    const main = overview().devices.find((d) => d.id === 'mtr-10')!;
    const whLifetime = main.values['e_act_del']!.value!;
    expect(whLifetime / 1000).toBeGreaterThan(30 * 24 * 392 * 0.5);
  });
});
