import { describe, expect, it } from 'vitest';
import { dayShape, inMockOutage, listDevices, overview, trend } from './engine';

describe('mock engine: one series for live values and history', () => {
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
