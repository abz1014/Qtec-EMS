import { describe, expect, it } from 'vitest';
import { alarm } from './testData';
import {
  hasOwnSeries,
  miniTrendMark,
  miniTrendSummary,
  miniTrendWindow,
  setpointRule,
} from './miniTrend';

const NOW = Date.parse('2026-12-03T16:16:29Z');
const min = (n: number) => n * 60_000;

describe('mini trend window', () => {
  it('is 30 min before the raise to 30 min after the clear, band = raise to clear', () => {
    const w = miniTrendWindow(
      { startedAt: '2026-12-03T08:00:00Z', clearedAt: '2026-12-03T08:20:00Z' },
      NOW,
    )!;
    expect(w.from).toBe(Date.parse('2026-12-03T07:30:00Z'));
    expect(w.to).toBeGreaterThanOrEqual(Date.parse('2026-12-03T08:50:00Z'));
    expect(w.to).toBeLessThanOrEqual(Date.parse('2026-12-03T08:51:00Z'));
    expect(w.band).toEqual({
      from: Date.parse('2026-12-03T08:00:00Z'),
      to: Date.parse('2026-12-03T08:20:00Z'),
    });
  });
  it('an active alarm runs to now and the window never reaches past now', () => {
    const w = miniTrendWindow({ startedAt: '2026-12-03T15:50:00Z', clearedAt: null }, NOW)!;
    expect(w.band.to).toBe(NOW);
    expect(w.to).toBeLessThanOrEqual(NOW + min(1));
  });
  it('is minute-aligned so the query key is stable', () => {
    const w = miniTrendWindow({ startedAt: '2026-12-03T08:00:13Z', clearedAt: null }, NOW)!;
    expect(w.from % min(1)).toBe(0);
    expect(w.to % min(1)).toBe(0);
  });
  it('has no window for an unreadable start', () => {
    expect(miniTrendWindow({ startedAt: 'nope', clearedAt: null }, NOW)).toBeNull();
  });
});

describe('mini trend setpoint and summary', () => {
  it('summarises the window, the setpoint, the band and the range for a screen reader', () => {
    const window = miniTrendWindow(
      { startedAt: '2026-12-03T08:00:00Z', clearedAt: '2026-12-03T08:20:00Z' },
      NOW,
    )!;
    const t = miniTrendSummary({
      title: 'Site Voltages L-N',
      unit: 'V',
      window,
      mark: 218.5,
      active: false,
      inBand: [216, null, 219.4],
    });
    expect(t).toContain('Site Voltages L-N');
    expect(t).toContain('setpoint 218.5 V');
    expect(t).toContain('alarm from');
    expect(t).toContain('ranged from 216.0 to 219.4 V');
  });
  it('says so when there is no setpoint or no reading in the band', () => {
    const window = miniTrendWindow({ startedAt: '2026-12-03T15:50:00Z', clearedAt: null }, NOW)!;
    const t = miniTrendSummary({
      title: 'Site Load',
      unit: 'kW',
      window,
      mark: null,
      active: true,
      inBand: [null],
    });
    expect(t).toContain('no setpoint');
    expect(t).toContain('alarm active since');
    expect(t).not.toContain('ranged');
  });
});

describe('setpoint per rule type', () => {
  const own = { own: true, unit: 'V' };
  const mk = (ruleType: string, over: Record<string, unknown> = {}) =>
    alarm({ id: 'x', ruleType, kind: ruleType as never, threshold: 218.5, unit: 'V', ...over });

  it('a level rule draws its limit on its own tag when the units match', () => {
    for (const t of ['voltage_ln', 'threshold', 'frequency', 'power_factor', 'derived_threshold'])
      expect(miniTrendMark(mk(t), own, null), t).toBe(218.5);
  });
  it('rounds the setpoint', () => {
    expect(miniTrendMark(mk('threshold', { threshold: 0.1 + 0.2 }), own, null)).toBe(0.3);
  });
  it('a level on a series that is not the alarm tag, or in another unit, is not drawn', () => {
    expect(miniTrendMark(mk('voltage_ln'), { own: false, unit: 'V' }, null)).toBeNull();
    expect(miniTrendMark(mk('voltage_ln'), { own: true, unit: 'kW' }, null)).toBeNull();
    expect(miniTrendMark(mk('voltage_ln'), { own: true, unit: null }, null)).toBeNull();
  });
  it('demand_mdi is a % of the contract MDI: kW with the MDI, nothing without it', () => {
    const d = mk('demand_mdi', { threshold: 90, unit: '%' });
    expect(miniTrendMark(d, { own: false, unit: 'kW' }, 1100)).toBe(990);
    expect(miniTrendMark(d, { own: false, unit: 'kW' }, null)).toBeNull();
    expect(miniTrendMark(d, { own: false, unit: 'kW' }, 0)).toBeNull();
  });
  it('demand_mdi already in kW is drawn as is, another unit is not', () => {
    expect(
      miniTrendMark(
        mk('demand_mdi', { threshold: 990, unit: 'kW' }),
        { own: false, unit: 'kW' },
        null,
      ),
    ).toBe(990);
    expect(
      miniTrendMark(
        mk('demand_mdi', { threshold: 990, unit: 'A' }),
        { own: false, unit: 'kW' },
        null,
      ),
    ).toBeNull();
  });
  it('stale, comm_loss, data_health, counter_reset and rate_of_change draw no setpoint', () => {
    for (const t of ['stale', 'comm_loss', 'data_health', 'counter_reset', 'rate_of_change']) {
      const a = mk(t, { threshold: 60, unit: '' });
      expect(setpointRule(a), t).toBe('none');
      expect(miniTrendMark(a, { own: true, unit: '' }, 1100), t).toBeNull();
    }
  });
  it('no limit, no setpoint', () => {
    expect(miniTrendMark(mk('voltage_ln', { threshold: null }), own, null)).toBeNull();
  });
  it('plots the alarm own tag only for level rules with a meter and a tag', () => {
    expect(hasOwnSeries(mk('voltage_ln', { deviceId: 'm1', tagKey: 'v_an' }))).toBe(true);
    expect(hasOwnSeries(mk('voltage_ln', { deviceId: null, tagKey: 'v_an' }))).toBe(false);
    expect(hasOwnSeries(mk('voltage_ln', { deviceId: 'm1', tagKey: null }))).toBe(false);
    expect(hasOwnSeries(mk('demand_mdi', { deviceId: 'm1', tagKey: 'p_total' }))).toBe(false);
    expect(hasOwnSeries(mk('stale', { deviceId: 'm1', tagKey: 'p_total' }))).toBe(false);
  });
});
