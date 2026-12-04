import { describe, expect, it } from 'vitest';
import { pfOf, pfSeries } from './model';

describe('power factor from kWh and kvarh', () => {
  it('is kWh / sqrt(kWh² + kvarh²)', () => {
    expect(pfOf(800, 600)).toBeCloseTo(0.8, 10);
    expect(pfOf(100, 0)).toBe(1);
  });
  it('is null without a reading or when both are zero', () => {
    expect(pfOf(null, 5)).toBeNull();
    expect(pfOf(5, null)).toBeNull();
    expect(pfOf(0, 0)).toBeNull();
  });
  it('rounds the series to 3 decimals', () => {
    expect(pfSeries([800, null, 0], [600, 1, 0])).toEqual([0.8, null, null]);
    expect(pfSeries([1000], [333])).toEqual([0.949]);
  });
});
