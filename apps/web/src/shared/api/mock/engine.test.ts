import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dayShape, inMockOutage, listDevices, overview, trend } from './engine';

describe('mock engine: one series for live values and history', () => {
  // The mock series is a function of "now" and ramps steeply in the morning, so the 1-minute smoothness check
  // is time-of-day dependent. Pin the clock to a fixed 18:00 PKT, so the 6 h window is clear of the morning ramp and outage (same idea as energy-truth.test.ts).
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-15T13:00:00Z') });
  });
  afterAll(() => {
    vi.useRealTimers();
  });
  it('the live load is inside the stored min/max of the surrounding buckets (peak >= live)', () => {
    const now = Date.now();
    for (const key of ['p_total', 'i_a', 'v_an']) {
      const t = trend('mtr-10', key, now - 3 * 3_600_000, now)!;
      const good = t.points.filter((p) => p.nGood > 0);
      const max = Math.max(...good.map((p) => p.max!));
      const min = Math.min(...good.map((p) => p.min!));
      const live = overview().devices.find((d) => d.id === 'mtr-10')!.values[key]!.value!;
      expect(live).toBeLessThanOrEqual(max);
      expect(live).toBeGreaterThanOrEqual(min);
    }
  });
  it('a month peak is never below the same meter 1-minute peak today', () => {
    const now = Date.now();
    const startOfDay = Math.floor((now + 5 * 3_600_000) / 86_400_000) * 86_400_000 - 5 * 3_600_000;
    const day = trend('mtr-10', 'p_total', startOfDay, now, 2000)!;
    const month = trend('mtr-10', 'p_total', now - 30 * 86_400_000, now, 2000)!;
    expect(day.resolution).toBe('1m');
    expect(month.resolution).toBe('1h');
    const peak = (t: NonNullable<typeof day>) =>
      Math.max(...t.points.filter((p) => p.nGood > 0).map((p) => p.max!));
    expect(peak(month)).toBeGreaterThanOrEqual(peak(day) - 1e-6);
  });
  it('history is deterministic: the same range reads the same twice', () => {
    const to = Math.floor(Date.now() / 60_000) * 60_000;
    expect(trend('mtr-10', 'p_total', to - 3_600_000, to)).toEqual(
      trend('mtr-10', 'p_total', to - 3_600_000, to),
    );
  });
  it('1-minute power history is smooth: no minute differs from the next by more than 2 %', () => {
    const to = Math.floor(Date.now() / 60_000) * 60_000;
    const t = trend('mtr-10', 'p_total', to - 6 * 3_600_000, to, 2000)!;
    const v = t.points.filter((p) => p.nGood > 0).map((p) => p.avg!);
    for (let i = 1; i < v.length; i++)
      expect(Math.abs(v[i]! - v[i - 1]!) / v[i - 1]!).toBeLessThan(0.02);
  });
  it('the daily shape is shared and smooth', () => {
    const a = dayShape(Date.UTC(2026, 11, 3, 6, 0));
    const b = dayShape(Date.UTC(2026, 11, 3, 6, 1));
    expect(Math.abs(a - b)).toBeLessThan(0.001);
    expect(a).toBeGreaterThanOrEqual(0.5);
    expect(a).toBeLessThanOrEqual(1);
  });
  it('the comm outage is at a fixed site time, so every page draws the gap in the same place', () => {
    const at = Date.UTC(2026, 11, 3, 6, 13); // 11:13 PKT
    const start = Date.UTC(2026, 11, 3, 3, 0); // 08:00 PKT
    expect(inMockOutage(start + 60_000, at)).toBe(true);
    expect(inMockOutage(start + 41 * 60_000, at)).toBe(false);
    expect(inMockOutage(start + 60_000, at + 600_000)).toBe(true); // stable as time moves on
    expect(listDevices().length).toBeGreaterThan(0);
  });
});

describe('mock engine: THD and apparent energy points', () => {
  it('serves THD inside plausible bands and e_app_del above e_act_del', () => {
    for (const d of overview().devices.filter((dev) => dev.online)) {
      for (const k of ['thd_v_an', 'thd_v_bn', 'thd_v_cn', 'thd_v_ln']) {
        const v = d.values[k]!;
        expect(v.unit).toBe('%');
        expect(v.value!).toBeGreaterThanOrEqual(1.5);
        expect(v.value!).toBeLessThanOrEqual(4);
      }
      for (const k of ['thd_i_a', 'thd_i_b', 'thd_i_c']) {
        expect(d.values[k]!.value!).toBeGreaterThanOrEqual(5);
        expect(d.values[k]!.value!).toBeLessThanOrEqual(25);
      }
      for (const k of ['thd_v_ab', 'thd_v_bc', 'thd_v_ca', 'thd_v_ll', 'thd_i_n']) {
        expect(d.values[k]!.unit).toBe('%');
        expect(d.values[k]!.value!).toBeGreaterThan(0);
      }
      const e = d.values;
      expect(e['e_app_sum']!.value!).toBeCloseTo(
        e['e_app_del']!.value! + e['e_app_rec']!.value!,
        3,
      );
      expect(e['e_app_net']!.value!).toBeCloseTo(
        e['e_app_del']!.value! - e['e_app_rec']!.value!,
        3,
      );
      expect(d.values['e_app_del']!.unit).toBe('VAh');
      expect(d.values['e_app_del']!.value!).toBeGreaterThan(d.values['e_act_del']!.value!);
    }
  });
});
