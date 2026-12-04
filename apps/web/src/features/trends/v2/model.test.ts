import { describe, expect, it } from 'vitest';
import { ALARM_TREND_PAD_MS } from '@qtech-ems/contracts';
import {
  axisLabel,
  escapeHtml,
  fmtDateTime,
  hourCeil,
  indexSpan,
  lastIdx,
  maxPointsFor,
  parseAlarmLink,
  rangeSubtitle,
  trendRange,
} from './model';

const H = 3_600_000;
const D = 24 * H;
// 2026-12-03 14:00 PKT = 09:00Z (Thursday)
const NOW = Date.UTC(2026, 11, 3, 9, 0);
const MIDNIGHT_PKT = Date.UTC(2026, 11, 2, 19, 0);

describe('trendRange', () => {
  it('last_24h ends at the next full hour and is 24 h long', () => {
    const r = trendRange('last_24h', NOW + 20 * 60_000);
    expect(r.to).toBe(NOW + H);
    expect(r.to - r.from).toBe(D);
    expect(r.live).toBe(true);
  });
  it('today starts at PKT midnight, never reaches past the next hour', () => {
    const r = trendRange('today', NOW);
    expect(r.from).toBe(MIDNIGHT_PKT);
    expect(r.to).toBe(NOW + H);
    expect(r.live).toBe(true);
  });
  it('yesterday is the closed previous PKT day', () => {
    const r = trendRange('yesterday', NOW);
    expect(r).toMatchObject({ from: MIDNIGHT_PKT - D, to: MIDNIGHT_PKT, live: false });
  });
  it('the window period uses the link window as is', () => {
    const w = { from: NOW - 2 * H, to: NOW };
    expect(trendRange('window', NOW, w)).toMatchObject({ ...w, live: false });
  });
  it('a window period without a link falls back to the last 24 hours', () => {
    expect(trendRange('window', NOW, null).id).toBe('last_24h');
  });
  it('is independent of the machine time zone (site hours are UTC hours)', () => {
    expect(hourCeil(Date.UTC(2026, 11, 3, 9, 59, 59))).toBe(Date.UTC(2026, 11, 3, 10));
  });
});

describe('labels', () => {
  it('formats site time', () => {
    expect(fmtDateTime(Date.UTC(2026, 11, 3, 7, 36))).toBe('03 Dec 2026 12:36');
  });
  it('subtitle carries the Pakistan Time suffix', () => {
    const r = trendRange('last_24h', NOW);
    expect(rangeSubtitle(r)).toBe('02 Dec 2026 15:00 – 03 Dec 2026 14:00 (Pakistan Time)');
  });
  it('axis labels: date+time for 24 h and long spans, time only for short windows', () => {
    const t = Date.UTC(2026, 11, 2, 10);
    expect(axisLabel(t, { id: 'last_24h', from: t, to: t + D })).toBe('02 Dec 15:00');
    expect(axisLabel(t, { id: 'yesterday', from: t, to: t + D })).toBe('15:00');
    expect(axisLabel(t, { id: 'last_7d', from: t, to: t + 7 * D })).toBe('02 Dec 15:00');
  });
  it('minute detail only on short ranges', () => {
    expect(maxPointsFor(0, 2 * H)).toBeGreaterThan(maxPointsFor(0, 24 * H));
  });
});

describe('parseAlarmLink (from, to, mark)', () => {
  const from = NOW - 2 * H;
  const to = NOW;
  it('reads a valid link', () => {
    const l = parseAlarmLink(`?from=${from}&to=${to}&mark=253`);
    expect(l.window).toEqual({ from, to });
    expect(l.mark).toBe(253);
  });
  it('accepts a decimal and a negative setpoint', () => {
    expect(parseAlarmLink('?mark=0.85').mark).toBe(0.85);
    expect(parseAlarmLink('?mark=-5').mark).toBe(-5);
  });
  it('ignores values that are not numbers, with no throw', () => {
    const l = parseAlarmLink('?from=abc&to=&mark=<img src=x>');
    expect(l).toEqual({ window: null, mark: null, band: null });
    expect(parseAlarmLink('?from=1e12&to=2e12&mark=1e999').window).toBeNull();
    expect(parseAlarmLink('?mark=Infinity').mark).toBeNull();
    expect(parseAlarmLink('?mark=NaN').mark).toBeNull();
  });
  it('ignores a reversed, empty or oversized window but keeps a valid mark', () => {
    expect(parseAlarmLink(`?from=${to}&to=${from}&mark=2`)).toMatchObject({
      window: null,
      mark: 2,
    });
    expect(parseAlarmLink(`?from=${from}&to=${from}`).window).toBeNull();
    expect(parseAlarmLink(`?from=${NOW - 61 * D}&to=${NOW}`).window).toBeNull();
  });
  it('needs both from and to', () => {
    expect(parseAlarmLink(`?from=${from}`).window).toBeNull();
    expect(parseAlarmLink(`?to=${to}`).window).toBeNull();
  });
  it('a ISO date is not an epoch and is ignored', () => {
    expect(parseAlarmLink('?from=2026-12-03T00:00:00Z&to=2026-12-04T00:00:00Z').window).toBeNull();
  });
  it('shades the alarm between the padding; a window of 2 x padding or less has no band', () => {
    const wide = parseAlarmLink(`?from=${from}&to=${to}`);
    expect(wide.band).toEqual({ from: from + ALARM_TREND_PAD_MS, to: to - ALARM_TREND_PAD_MS });
    const short = parseAlarmLink(`?from=${to - H}&to=${to}`);
    expect(short.band).toBeNull();
    const edge = parseAlarmLink(`?from=${to - 2 * ALARM_TREND_PAD_MS}&to=${to}`);
    expect(edge.band).toBeNull();
  });
  it('named start/end override the padding band when inside the window', () => {
    const l = parseAlarmLink(`?from=${from}&to=${to}&start=${from + H}&end=${from + 90 * 60_000}`);
    expect(l.band).toEqual({ from: from + H, to: from + 90 * 60_000 });
    const out = parseAlarmLink(`?from=${from}&to=${to}&start=${from - H}&end=${to}`);
    expect(out.band).not.toEqual({ from: from - H, to });
  });
  it('parses mark with Number and a bound', () => {
    expect(parseAlarmLink('?mark=1e3').mark).toBe(1000);
    expect(parseAlarmLink('?mark=').mark).toBeNull();
    expect(parseAlarmLink('?mark=%20').mark).toBeNull();
    expect(parseAlarmLink('?mark=1e10').mark).toBeNull();
    expect(parseAlarmLink('?mark=253.4').mark).toBe(253.4);
  });
  it('accepts URLSearchParams', () => {
    expect(parseAlarmLink(new URLSearchParams({ mark: '1' })).mark).toBe(1);
  });
});

describe('helpers', () => {
  it('escapes HTML', () => {
    expect(escapeHtml(`<img src=x onerror="a('b')">&`)).toBe(
      '&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;',
    );
  });
  it('lastIdx skips gaps', () => {
    expect(lastIdx([1, 2, null, null])).toBe(1);
    expect(lastIdx([null])).toBe(-1);
  });
  it('indexSpan covers the window with the nearest points', () => {
    const t = [0, 10, 20, 30, 40];
    expect(indexSpan(t, 12, 28)).toEqual([1, 3]);
    expect(indexSpan([], 0, 1)).toBeNull();
  });
});
