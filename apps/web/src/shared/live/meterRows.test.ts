import { describe, expect, it } from 'vitest';
import type { Overview } from '@/shared/api/types';
import { buildRows, mergeLiveOverview } from './meterRows';
import { meterStateOf } from './meterState';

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

describe('shared meter state', () => {
  it('derives one state: online, comm fail with a stored since-time, or never connected', () => {
    expect(meterStateOf(true, null)).toMatchObject({ kind: 'online', online: true, since: null });
    const down = meterStateOf(false, '2026-01-01T01:55:00Z');
    expect(down).toMatchObject({ kind: 'comm_fail', online: false, since: '2026-01-01T01:55:00Z' });
    expect(down.label).toMatch(/^Comm fail since /);
    expect(meterStateOf(false, null)).toMatchObject({ kind: 'never', label: 'Never connected' });
  });

  it('shows no energy for a meter that never connected, even if the snapshot carries a number', () => {
    const never: Overview = {
      generated_at: ov.generated_at,
      devices: [
        {
          id: 'n',
          name: 'N',
          online: false,
          last_seen: null,
          today_kwh: 131,
          today_complete: true,
          values: {},
        },
      ],
    };
    const [row] = buildRows(never, {});
    expect(row!.state.kind).toBe('never');
    expect(row!.todayKwh).toBeNull();
  });
});

describe('mergeLiveOverview', () => {
  it('a gadget reads the live kW, so it agrees with the cards (same value as buildRows)', () => {
    const live = { a: { online: true, values: { p_total: { v: 12, q: 0 as const, t: 'now' } } } };
    const merged = mergeLiveOverview(ov, live);
    expect(merged.devices[0]!.values['p_total']).toEqual({
      value: 12,
      quality: 0,
      time: 'now',
      unit: 'kW',
    });
    expect(merged.devices[0]!.values['freq']!.value).toBe(50); // not carried by the stream: snapshot stays
    expect(buildRows(merged, {})[0]!.kw.value).toBe(buildRows(ov, live)[0]!.kw.value);
  });
  it('live offline is honoured and meters without a live entry are untouched', () => {
    const merged = mergeLiveOverview(ov, { b: { online: false, values: {} } });
    expect(merged.devices[1]!.online).toBe(false);
    expect(merged.devices[0]).toBe(ov.devices[0]);
    expect(mergeLiveOverview(ov, {})).toBe(ov);
  });
});
