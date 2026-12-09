import { describe, expect, it, vi } from 'vitest';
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

  // The seeded history runs from 1 Jul 2026 to "now", with one planned maintenance restart (stop + start) every
  // 70 days after the install start, so the number of service events grows with the date. The bound has to grow
  // with it: a fixed "at most 7" broke on 8 Feb 2027, when the fourth maintenance restart fell due.
  const HISTORY_START = Date.UTC(2026, 5, 30, 19); // 1 Jul 2026 00:00 PKT
  const maxServiceEvents = (now: number) =>
    1 + 2 * Math.ceil((now - HISTORY_START) / (70 * 86_400_000));

  const expectPlausible = (now: number) => {
    const items = events(new URLSearchParams({ limit: '500' })).items;
    const restarts = items.filter((e) =>
      ['service_start', 'service_stop', 'watchdog_restart'].includes(e.kind),
    );
    expect(restarts.length).toBeLessThanOrEqual(maxServiceEvents(now));
    expect(items.some((e) => e.kind === 'watchdog_restart')).toBe(false);
    const last24h = items.filter((e) => now - Date.parse(e.time) < 86_400_000);
    expect(last24h.length).toBeLessThanOrEqual(12);
  };

  it('are plausible: no restart storms, a handful of service events in months', () => {
    expectPlausible(Date.now());
  });

  it('stay plausible a year and a half later (the service events grow with the date, slowly)', () => {
    const later = Date.parse('2028-02-29T07:00:00Z');
    vi.useFakeTimers({ toFake: ['Date'], now: later });
    try {
      expectPlausible(later);
    } finally {
      vi.useRealTimers();
    }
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
