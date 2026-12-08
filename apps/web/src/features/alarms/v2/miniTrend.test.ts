import { describe, expect, it } from 'vitest';
import { miniTrendMark, miniTrendSummary, miniTrendWindow } from './miniTrend';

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
  it('rounds the setpoint; no threshold, no setpoint', () => {
    expect(miniTrendMark({ threshold: 0.1 + 0.2 })).toBe(0.3);
    expect(miniTrendMark({ threshold: null })).toBeNull();
    expect(miniTrendMark({ threshold: Number.NaN })).toBeNull();
  });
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
