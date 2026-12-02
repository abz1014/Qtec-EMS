import { describe, expect, it } from 'vitest';
import type { Overview } from '@/shared/api/types';
import { buildRows, computeTotals, sumHistories } from './model';

const ov: Overview = {
  generated_at: '2026-01-01T00:00:00Z',
  devices: [
    {
      id: 'a',
      name: 'A',
      online: true,
      last_seen: '2026-01-01T00:00:00Z',
      today_kwh: 100,
      today_complete: true,
      values: {
        p_total: { value: 10, quality: 0, time: 't', unit: 'kW' },
        freq: { value: 50, quality: 0, time: 't', unit: 'Hz' },
        pf_total_lead: { value: 1, quality: 0, time: 't', unit: null },
      },
    },
    {
      id: 'b',
      name: 'B',
      online: true,
      last_seen: '2026-01-01T00:00:00Z',
      today_kwh: null,
      today_complete: false,
      values: {
        p_total: { value: 30, quality: 0, time: 't', unit: 'kW' },
        freq: { value: 49.9, quality: 0, time: 't', unit: 'Hz' },
      },
    },
    {
      id: 'c',
      name: 'C',
      online: false,
      last_seen: '2025-12-31T10:00:00Z',
      today_kwh: 5,
      today_complete: true,
      values: { p_total: { value: 999, quality: 0, time: 't', unit: 'kW' } },
    },
  ],
};

describe('overview model', () => {
  it('totals only count online meters with displayable values', () => {
    const t = computeTotals(buildRows(ov, {}));
    expect(t.totalKw).toBe(40);
    expect(t.online).toBe(2);
    expect(t.total).toBe(3);
    expect(t.avgHz).toBeCloseTo(49.95);
    expect(t.todayKwh).toBe(105);
    expect(t.todayPartial).toBe(true);
  });
  it('live values override overview and live offline wins', () => {
    const rows = buildRows(ov, {
      a: { online: true, values: { p_total: { v: 12, q: 0, t: 't' } } },
      b: { online: false, values: {} },
    });
    expect(rows[0]!.kw.value).toBe(12);
    expect(rows[1]!.online).toBe(false);
    expect(rows[1]!.kw).toEqual({ value: null, quality: 2 });
    expect(computeTotals(rows).totalKw).toBe(12);
  });
  it('offline meters never leak their last value', () => {
    const rows = buildRows(ov, {});
    expect(rows[2]!.kw.value).toBeNull();
  });
  it('reads lead/lag from pf_total_lead', () => {
    expect(buildRows(ov, {})[0]!.pfLead).toBe(true);
    expect(buildRows(ov, {})[1]!.pfLead).toBeNull();
  });
  it('returns null total when nothing is displayable', () => {
    expect(computeTotals([]).totalKw).toBeNull();
  });
  it('sums histories with forward fill', () => {
    const h = (pairs: [number, number][]) => pairs.map(([t, v]) => ({ t, v }));
    const out = sumHistories(
      [
        h([
          [0, 1],
          [10_000, 2],
        ]),
        h([
          [0, 10],
          [5_000, 20],
        ]),
      ],
      5000,
    );
    expect(out.map((p) => p.v)).toEqual([11, 21, 22]);
  });
});
