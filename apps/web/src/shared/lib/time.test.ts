import { describe, expect, it, vi } from 'vitest';
import {
  SITE_TZ,
  fmtOfflineLabel,
  fmtSince,
  fmtSiteDateTime,
  fmtSiteDay,
  fmtSiteTime,
} from './time';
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

describe('fmtSince with reused formatters', () => {
  // The expressions fmtSince had before, written out.
  const before = (iso: string | null | undefined, now: Date) => {
    if (!iso) return 'unknown';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return 'unknown';
    const sameDay =
      d.toLocaleDateString('en-CA', { timeZone: SITE_TZ }) ===
      now.toLocaleDateString('en-CA', { timeZone: SITE_TZ });
    const t = d.toLocaleTimeString('en-GB', {
      timeZone: SITE_TZ,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    if (sameDay) return t;
    const day = d.toLocaleDateString('en-GB', {
      timeZone: SITE_TZ,
      day: '2-digit',
      month: 'short',
    });
    return `${day} ${t}`;
  };
  const at = (s: string) => new Date(s).getTime();
  const nows = [
    new Date('2026-12-02T12:00:00Z'),
    new Date('2026-12-02T18:59:59.999Z'), // last instant of 2 Dec in site time
    new Date('2026-12-02T19:00:00Z'), // site midnight
    new Date('2026-12-31T18:59:59Z'),
    new Date('2026-12-31T19:00:00Z'), // new year in site time
    new Date(Number.NaN),
  ];
  const offsets = [0, 1, -1, 59_999, -60_000, 3_600_000, -3_600_000, 86_400_000, -86_400_000];
  const times = [
    ...nows.slice(0, 5).flatMap((n) => offsets.map((o) => new Date(n.getTime() + o).toISOString())),
    ...Array.from({ length: 400 }, (_, i) =>
      new Date(at('2025-11-01T00:00:00Z') + i * 97_654_321).toISOString(),
    ),
    '1969-12-31T23:59:59Z',
    '0001-01-01T00:00:00Z',
    '2026-12-03',
    'not a date',
    '',
    null,
    undefined,
  ];

  it('gives exactly the text the toLocale calls gave', () => {
    for (const now of nows) {
      for (const iso of times) {
        expect(fmtSince(iso, now), `${iso} at ${now.getTime()}`).toBe(before(iso, now));
      }
    }
  });

  it('creates no new formatter on repeated calls', () => {
    const now = new Date('2026-12-02T12:00:00Z');
    fmtSince('2026-12-02T10:30:00Z', now);
    const made = vi.spyOn(Intl, 'DateTimeFormat');
    const locale = [
      vi.spyOn(Date.prototype, 'toLocaleString'),
      vi.spyOn(Date.prototype, 'toLocaleDateString'),
      vi.spyOn(Date.prototype, 'toLocaleTimeString'),
    ];
    try {
      for (let i = 0; i < 50; i++) {
        fmtSince('2026-12-02T10:30:00Z', now); // same day
        fmtSince('2026-11-30T10:30:00Z', now); // another day
      }
      expect(made).toHaveBeenCalledTimes(0);
      for (const spy of locale) expect(spy).toHaveBeenCalledTimes(0);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
