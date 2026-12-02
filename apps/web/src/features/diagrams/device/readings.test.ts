import { describe, expect, it } from 'vitest';
import type { DeviceLatest, TrendPoint } from '@/shared/api/types';
import {
  PKT_OFFSET_MS,
  balanceTone,
  buildReadingRows,
  buildTrendSeries,
  counterToK,
  fmtShifted,
  mergeReadings,
  phaseBalance,
  rangeWindow,
  usable,
  type Reading,
} from './readings';

const r = (value: number | null, quality = 0, unit: string | null = null): Reading => ({
  value,
  quality,
  time: '2026-12-02T10:00:00Z',
  unit,
});

describe('phaseBalance', () => {
  it('computes mean, deviation and unbalance', () => {
    const b = phaseBalance([
      { key: 'i_a', label: 'L1', reading: r(110) },
      { key: 'i_b', label: 'L2', reading: r(100) },
      { key: 'i_c', label: 'L3', reading: r(90) },
    ]);
    expect(b.mean).toBe(100);
    expect(b.max).toBe(110);
    expect(b.unbalancePct).toBeCloseTo(10);
    expect(b.rows.map((x) => x.devPct)).toEqual([10, 0, -10]);
  });

  it('never treats a bad phase as 0', () => {
    const b = phaseBalance([
      { key: 'i_a', label: 'L1', reading: r(100) },
      { key: 'i_b', label: 'L2', reading: r(0, 3) },
      { key: 'i_c', label: 'L3', reading: r(null, 2) },
    ]);
    expect(b.rows[1]!.value).toBeNull();
    expect(b.rows[2]!.value).toBeNull();
    expect(b.mean).toBe(100);
    expect(b.unbalancePct).toBeNull(); // one usable phase is not enough
  });

  it('handles all missing and a zero mean', () => {
    expect(phaseBalance([{ key: 'a', label: 'L1', reading: undefined }]).mean).toBeNull();
    const z = phaseBalance([
      { key: 'a', label: 'L1', reading: r(0) },
      { key: 'b', label: 'L2', reading: r(0) },
    ]);
    expect(z.unbalancePct).toBeNull();
  });
});

describe('balanceTone', () => {
  it('classifies by thresholds', () => {
    expect(balanceTone(null, 2, 3)).toBeNull();
    expect(balanceTone(1, 2, 3)).toBe('good');
    expect(balanceTone(2, 2, 3)).toBe('warn');
    expect(balanceTone(5, 2, 3)).toBe('bad');
  });
});

describe('units and readings', () => {
  it('converts Wh/VARh counters to kWh/kVARh', () => {
    expect(counterToK(r(1_500_000, 0, 'Wh'))).toBe(1500);
    expect(counterToK(r(2500, 0, 'VARh'))).toBe(2.5);
    expect(counterToK(r(12, 0, 'kWh'))).toBe(12);
    expect(counterToK(r(1000, 2, 'Wh'))).toBeNull();
    expect(usable(r(5, 3))).toBeNull();
    expect(usable(r(5, 1))).toBe(5);
  });

  it('merges live over latest only when newer, and keeps units', () => {
    const latest: DeviceLatest = {
      device_id: 'm',
      values: [
        { key: 'freq', unit: 'Hz', value: 50, quality: 0, time: '2026-12-02T10:00:00Z' },
        { key: 'p_total', unit: 'kW', value: 100, quality: 0, time: '2026-12-02T10:00:00Z' },
      ],
    };
    const live = {
      online: true,
      values: {
        freq: { v: 49.9, q: 0 as const, t: '2026-12-02T10:00:05Z' },
        p_total: { v: 1, q: 0 as const, t: '2026-12-02T09:00:00Z' },
      },
    };
    const m = mergeReadings(latest, live, [{ key: 'v_an', unit: 'V', is_counter: false }]);
    expect(m['freq']).toMatchObject({ value: 49.9, unit: 'Hz' });
    expect(m['p_total']!.value).toBe(100);
    expect(m['v_an']).toMatchObject({ value: null, quality: 2, unit: 'V' });
  });

  it('builds table rows with counters in kWh and bad values as null', () => {
    const rows = buildReadingRows({
      e_act_del: r(2_000_000, 0, 'Wh'),
      e_react_del: r(5000, 0, 'VARh'),
      freq: r(0, 3, 'Hz'),
    });
    const by = Object.fromEntries(rows.map((x) => [x.key, x]));
    expect(by['e_act_del']).toMatchObject({ value: 2000, unit: 'kWh' });
    expect(by['e_react_del']).toMatchObject({ value: 5, unit: 'kVARh' });
    expect(by['freq']!.value).toBeNull();
  });
});

const pt = (min: number, avg: number | null, extra: Partial<TrendPoint> = {}): TrendPoint => ({
  ts: new Date(Date.UTC(2026, 11, 2, 10, min)).toISOString(),
  avg,
  min: avg === null ? null : avg - 1,
  max: avg === null ? null : avg + 1,
  nGood: avg === null ? 0 : 10,
  ...extra,
});

describe('buildTrendSeries', () => {
  it('shifts to site time and builds a stacked band', () => {
    const s = buildTrendSeries([pt(0, 10), pt(1, 12)], '1m');
    expect(s.avg[0]![0]).toBe(Date.UTC(2026, 11, 2, 10, 0) + PKT_OFFSET_MS);
    expect(s.bandLow.map((p) => p[1])).toEqual([9, 11]);
    expect(s.bandSpan.map((p) => p[1])).toEqual([2, 2]);
    expect(s.hasBand).toBe(true);
    expect(s.hasData).toBe(true);
  });

  it('turns empty buckets and holes into null breaks, never 0', () => {
    const s = buildTrendSeries([pt(0, 10), pt(1, null), pt(2, 11), pt(10, 12)], '1m');
    const ys = s.avg.map((p) => p[1]);
    expect(ys).toEqual([10, null, 11, null, 12]); // explicit null bucket + inserted break for the hole
    expect(ys).not.toContain(0);
  });

  it('reports no data when every bucket is empty', () => {
    const s = buildTrendSeries([pt(0, null), pt(1, null)], '1m');
    expect(s.hasData).toBe(false);
    expect(s.hasBand).toBe(false);
  });

  it('appends only live samples newer than the stored series', () => {
    const base = Date.UTC(2026, 11, 2, 10, 1);
    const s = buildTrendSeries([pt(0, 10), pt(1, 12)], '1m', [
      { t: base + 30_000, v: 99 }, // inside the last (partial) bucket, dropped
      { t: base + 90_000, v: 13 },
      { t: base + 91_000, v: 14 },
    ]);
    expect(s.avg.map((p) => p[1])).toEqual([10, 12, 13, 14]);
  });

  it('handles an empty response', () => {
    const s = buildTrendSeries([], '1h');
    expect(s.avg).toEqual([]);
    expect(s.hasData).toBe(false);
  });
});

describe('time helpers', () => {
  it('formats shifted values as Karachi wall-clock', () => {
    const x = Date.UTC(2026, 11, 2, 9, 5, 7) + PKT_OFFSET_MS; // 09:05:07Z = 14:05:07 PKT
    expect(fmtShifted(x, true)).toBe('02 Dec, 14:05:07');
    expect(fmtShifted(x, false, false)).toBe('14:05');
  });

  it('builds a range window ending now', () => {
    const now = Date.UTC(2026, 11, 2, 12);
    const w = rangeWindow('24h', now);
    expect(Date.parse(w.to) - Date.parse(w.from)).toBe(86_400_000);
    expect(w.to).toBe(new Date(now).toISOString());
  });
});
