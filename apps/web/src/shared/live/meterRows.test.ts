import { describe, expect, it } from 'vitest';
import type { Overview } from '@/shared/api/types';
import { buildRows } from './meterRows';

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

describe('meter rows', () => {
  it('live values override overview and live offline wins', () => {
    const rows = buildRows(ov, {
      a: { online: true, values: { p_total: { v: 12, q: 0, t: 't' } } },
      b: { online: false, values: {} },
    });
    expect(rows[0]!.kw.value).toBe(12);
    expect(rows[1]!.online).toBe(false);
    expect(rows[1]!.kw).toEqual({ value: null, quality: 2 });
  });
  it('offline meters never leak their last value', () => {
    const rows = buildRows(ov, {});
    expect(rows[2]!.kw.value).toBeNull();
  });
  it('reads lead/lag from pf_total_lead', () => {
    expect(buildRows(ov, {})[0]!.pfLead).toBe(true);
    expect(buildRows(ov, {})[1]!.pfLead).toBeNull();
  });
});
