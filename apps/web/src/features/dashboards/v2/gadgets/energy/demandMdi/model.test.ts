import { describe, expect, it } from 'vitest';
import { DEMAND_REGISTER_KEYS, siteMidnight } from '@qtech-ems/contracts';
import { axisOf, combinePeaks, DEMAND_KEYS, overallPeak, pickPeak } from './model';

const D0 = siteMidnight(2026, 11, 1);
const starts = axisOf({ from: D0, to: D0 + 3 * 86_400_000, label: '' }, 'day');
const at = new Date(D0 + 10 * 3_600_000).toISOString();

describe('pickPeak (the stats entries of one bucket)', () => {
  it('takes the first demand key with a maximum, in K1 order, with its time', () => {
    const e = [
      { key: 'p_dmd_present', unit: null, max: null, maxAt: null, error: 'not_found' },
      { key: 'p_dmd_peak', unit: 'kW', max: 640, maxAt: at },
      { key: 'p_total', unit: 'kW', max: 700, maxAt: at },
    ];
    expect(pickPeak(e)).toEqual({ kw: 640, at: Date.parse(at) });
  });
  it('converts W and MW to kW and skips unknown units', () => {
    expect(pickPeak([{ key: 'p_total', unit: 'W', max: 500_000, maxAt: at }]).kw).toBe(500);
    expect(pickPeak([{ key: 'p_total', unit: 'kVA', max: 5, maxAt: at }]).kw).toBeNull();
  });
});

describe('the demand registers', () => {
  it('are the shared list the API reads and picks by', () => {
    expect(DEMAND_KEYS).toBe(DEMAND_REGISTER_KEYS);
  });
});

describe('combinePeaks', () => {
  it('one meter: its peak and the time of it; MDI = stats peak', () => {
    const s = combinePeaks(starts, [
      [
        { kw: 610, at: 1 },
        { kw: 330, at: 2 },
        { kw: null, at: null },
      ],
    ]);
    expect(s.peak).toEqual([610, 330, null]);
    expect(s.at).toEqual([1, 2, null]);
    expect(overallPeak(s)).toEqual({ kw: 610, at: 1 });
  });
  it('several meters: sum of the meter peaks, no single time', () => {
    const s = combinePeaks(starts, [
      [
        { kw: 210, at: 1 },
        { kw: 1, at: 2 },
        { kw: 1, at: 3 },
      ],
      [
        { kw: 90, at: 4 },
        { kw: 2, at: 5 },
        { kw: 2, at: 6 },
      ],
    ]);
    expect(s.peak).toEqual([300, 3, 3]);
    expect(s.at).toEqual([null, null, null]);
  });
  it('a meter without a reading makes the bucket null, not a lower sum', () => {
    const s = combinePeaks(starts, [
      [{ kw: 210, at: 1 }, undefined, { kw: 1, at: 1 }],
      [
        { kw: 90, at: 4 },
        { kw: 2, at: 5 },
        { kw: null, at: null },
      ],
    ]);
    expect(s.peak).toEqual([300, null, null]);
  });
});
