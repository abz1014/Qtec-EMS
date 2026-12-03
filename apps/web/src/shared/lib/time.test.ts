import { describe, expect, it } from 'vitest';
import { fmtOfflineLabel, fmtSiteDateTime, fmtSiteDay, fmtSiteTime } from './time';
import { siteAxisLabel, buildLineOption, buildPalette } from '@/design/charts';
import { niceAxis, formatTick } from '@/design/charts';
import { tooltipFormatter } from '@/design/charts';
import { buildTrendSeries } from '@/features/diagrams/device/readings';
import { buildDeviceTrendOption } from '@/features/diagrams/device/charts';

// 2026-12-03 06:00:00Z = 11:00 PKT. These assertions must hold in every browser time zone
// (CI runs this file under TZ=UTC and TZ=America/New_York as well as the default).
const T = Date.UTC(2026, 11, 3, 6, 0, 0);

describe('site time formatting is independent of the browser time zone', () => {
  it('formats Asia/Karachi wall-clock', () => {
    expect(fmtSiteTime(T)).toBe('11:00');
    expect(fmtSiteTime(T + 5_000, true)).toBe('11:00:05');
    expect(fmtSiteDay(T)).toBe('3 Dec');
    expect(fmtSiteDateTime(T)).toBe('03 Dec, 11:00');
  });
  it('rolls the date at site midnight, not UTC midnight', () => {
    const justBefore = Date.UTC(2026, 11, 2, 18, 59); // 23:59 PKT on 2 Dec
    const midnight = Date.UTC(2026, 11, 2, 19, 0); // 00:00 PKT on 3 Dec
    expect(fmtSiteDateTime(justBefore)).toBe('02 Dec, 23:59');
    expect(siteAxisLabel(midnight)).toBe('3 Dec');
    expect(siteAxisLabel(T)).toBe('11:00');
    expect(siteAxisLabel(T, true)).toBe('3 Dec');
  });
  it('tooltip header uses site time for a time axis', () => {
    const html = tooltipFormatter('kW')([{ seriesName: 'P', value: [T, 12], axisValue: T }]);
    expect(html).toContain('03 Dec, 11:00');
  });
});

describe('device trend axis', () => {
  it('keeps real epochs (no +5 h shift) and ends the axis at now', () => {
    const t0 = Date.UTC(2026, 11, 3, 5, 0);
    const s = buildTrendSeries(
      [{ ts: new Date(t0).toISOString(), avg: 10, min: 9, max: 11, nGood: 5 }],
      '1m',
    );
    expect(s.avg[0]![0]).toBe(t0);
    const now = T;
    const opt = buildDeviceTrendOption({
      name: 'Power',
      points: s.avg,
      unit: 'kW',
      limits: [],
      palette: buildPalette(() => ''),
      reducedMotion: true,
      xRange: { from: now - 86_400_000, to: now },
    }) as unknown as {
      useUTC: boolean;
      xAxis: { min: number; max: number; axisLabel: { formatter: (v: number) => string } };
    };
    expect(opt.useUTC).toBe(true);
    expect(opt.xAxis.max).toBe(now);
    expect(opt.xAxis.axisLabel.formatter(opt.xAxis.max)).toBe('11:00'); // last tick = now in PKT
    expect(opt.xAxis.axisLabel.formatter(opt.xAxis.min)).toBe('11:00');
  });
});

describe('nice axis', () => {
  it('rounds bounds and never leaks float noise', () => {
    const a = niceAxis(165.31, 382.23, { includeZero: false });
    expect(a).toEqual({ min: 150, max: 400, interval: 50 });
    expect(formatTick(a.max, a.interval)).toBe('400');
    expect(niceAxis(0.95, 1.0, { max: 1 }).max).toBe(1);
    expect(formatTick(0.30000000000000004, 0.05)).toBe('0.30');
    expect(formatTick(2.5, 2.5)).toBe('2.5');
    expect(formatTick(-0.0001, 1)).toBe('0');
  });
  it('line option ticks are rounded and include the limits', () => {
    const o = buildLineOption({
      series: [
        {
          name: 'V',
          points: [
            [T, 228.37],
            [T + 60_000, 231.91],
          ],
        },
      ],
      palette: buildPalette(() => ''),
      reducedMotion: true,
      limits: [{ value: 253, label: 'Max' }],
      includeZero: false,
    }) as unknown as { yAxis: { min: number; max: number; interval: number } };
    expect(o.yAxis.max).toBeGreaterThanOrEqual(253);
    expect(o.yAxis.min).toBeLessThanOrEqual(228.37);
    expect(o.yAxis.min % o.yAxis.interval).toBe(0);
  });
});

describe('fmtOfflineLabel', () => {
  it('says Never connected when the meter has never produced a reading', () => {
    expect(fmtOfflineLabel(null)).toBe('Never connected');
    expect(fmtOfflineLabel(undefined)).toBe('Never connected');
  });
  it('names the time of the last reading otherwise', () => {
    const now = new Date('2026-12-02T12:00:00Z');
    expect(fmtOfflineLabel('2026-12-02T10:30:00Z', now)).toBe('Comm fail since 15:30');
  });
});
