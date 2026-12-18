import { describe, expect, it } from 'vitest';
import { ALARM_TREND_PAD_MS, DEFAULT_CALENDAR_RULE, startOfSiteDay } from '@qtech-ems/contracts';
import { powerTrendHref } from '../link';
import {
  DETAIL_PERIODS,
  resolveDetailPeriod,
  type DetailPeriodKey,
} from '@/features/dashboards/detail/detailPeriod';
import { trendsHref } from '@/features/dashboards/detail/trendsLink';
import {
  axisLabel,
  escapeHtml,
  withTodayText,
  fmtDateTime,
  hourCeil,
  indexSpan,
  lastIdx,
  maxPointsFor,
  parseAlarmLink,
  parseLegacyQuery,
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
  it('24 h and 7 d come back as hourly points, 30 d as daily ones (the API rule of pickResolution)', () => {
    // mirror of pickResolution in apps/api/src/history/trend.service.ts
    const resolution = (span: number): '1m' | '1h' | '1d' => {
      const sec = span / 1000;
      const maxPoints = maxPointsFor(0, span);
      let r: '1m' | '1h' | '1d' = sec <= 2 * 86400 ? '1m' : sec <= 60 * 86400 ? '1h' : '1d';
      if (r === '1m' && sec / 60 > maxPoints) r = '1h';
      if (r === '1h' && sec / 3600 > maxPoints) r = '1d';
      return r;
    };
    expect(resolution(2 * H)).toBe('1m');
    expect(resolution(6 * H)).toBe('1m');
    expect(resolution(24 * H)).toBe('1h');
    expect(resolution(7 * D)).toBe('1h');
    expect(resolution(7 * D + H)).toBe('1h');
    expect(resolution(30 * D)).toBe('1d');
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

describe('parseLegacyQuery (v1 link parameters)', () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const AT = Date.UTC(2026, 11, 3, 8, 30);
  const power = (q: string) => parseLegacyQuery('power', q, NOW);
  const energy = (q: string) => parseLegacyQuery('energy', q, NOW);

  it.each([
    ['kw', 'kw'],
    ['v', 'vln'],
    ['a', 'i'],
    ['hz', 'hz'],
    ['pf', 'pf'],
    ['kwh', null],
    ['constructor', null],
    ['', null],
  ])('power qty=%s -> %s', (qty, want) => {
    expect(power(`qty=${qty}`).qty).toBe(want);
  });

  it('power meters: comma list, trimmed, de-duplicated, empty ignored', () => {
    expect(power('meters=mtr-1,%20mtr-2,mtr-1,,').meters).toEqual(['mtr-1', 'mtr-2']);
    expect(power('').meters).toEqual([]);
  });

  it('power at is a +/- 1 h window (ISO and epoch ms)', () => {
    for (const at of [iso(AT), String(AT)]) {
      const r = power(`at=${at}`);
      expect(r.period).toBe('window');
      expect(r.window).toEqual({ from: AT - H, to: AT + H });
    }
  });

  it('power from+to ISO is the window; at wins over from+to', () => {
    const r = power(`from=${iso(AT - 3 * H)}&to=${iso(AT)}`);
    expect(r.window).toEqual({ from: AT - 3 * H, to: AT });
    expect(power(`at=${iso(AT)}&from=${iso(AT - 3 * H)}&to=${iso(AT)}`).window).toEqual({
      from: AT - H,
      to: AT + H,
    });
  });

  it.each([
    ['junk at', 'at=nope'],
    ['reversed', `from=${iso(AT)}&to=${iso(AT - H)}`],
    ['over 60 days', `from=${iso(AT - 61 * D)}&to=${iso(AT)}`],
    ['only from', `from=${iso(AT)}`],
    ['junk from/to', 'from=a&to=b'],
  ])('power %s: no window, default period', (_n, q) => {
    const r = power(q);
    expect(r.period).toBeNull();
    expect(r.window).toBeNull();
  });

  it('power ignores energy-only parameters', () => {
    expect(power('preset=7d&metric=e_react_del').period).toBeNull();
  });

  it.each([
    ['today', 'today'],
    ['yesterday', 'yesterday'],
    ['7d', 'last_7d'],
    ['30d', 'last_30d'],
  ])('energy preset=%s -> %s', (preset, want) => {
    const r = energy(`preset=${preset}`);
    expect(r.period).toBe(want);
    expect(r.window).toBeNull();
  });

  it('energy preset=month is the live this_month period (no frozen window)', () => {
    const r = energy('preset=month');
    expect(r.period).toBe('this_month');
    expect(r.window).toBeNull();
    expect(r.notes).toEqual([]);
  });

  it('energy preset=custom: inclusive site dates -> window of whole days', () => {
    const r = energy('preset=custom&from=2026-11-03&to=2026-11-09');
    expect(r.period).toBe('window');
    expect(r.window).toEqual({
      from: Date.UTC(2026, 10, 2, 19, 0),
      to: Date.UTC(2026, 10, 9, 19, 0),
    });
  });

  it.each([
    ['missing dates', 'preset=custom'],
    ['bad format', 'preset=custom&from=03/11/2026&to=2026-11-09'],
    ['reversed', 'preset=custom&from=2026-11-09&to=2026-11-03'],
    ['over 60 days', 'preset=custom&from=2026-01-01&to=2026-11-03'],
  ])('energy custom %s: default period and a note', (_n, q) => {
    const r = energy(q);
    expect(r.period).toBeNull();
    expect(r.window).toBeNull();
    expect(r.notes).toHaveLength(1);
  });

  it('energy unknown preset is ignored without a note; from/to alone are ignored', () => {
    const r = energy('preset=weird&from=2026-11-03&to=2026-11-09');
    expect(r).toMatchObject({ period: null, window: null, notes: [] });
  });

  it('energy metric: e_act_del is fine, anything else is ignored with a note', () => {
    expect(energy('metric=e_act_del').notes).toEqual([]);
    expect(energy('').notes).toEqual([]);
    expect(energy('metric=e_react_del').notes).toHaveLength(1);
    expect(energy('metric=nope').notes).toHaveLength(1);
  });

  it('energy meters and a URLSearchParams input', () => {
    const r = parseLegacyQuery('energy', new URLSearchParams('meters=a,b&preset=7d'), NOW);
    expect(r).toMatchObject({ meters: ['a', 'b'], period: 'last_7d' });
  });

  it('power: junk at, and an unusable from/to, each give a note', () => {
    expect(power('at=nope').notes).toHaveLength(1);
    expect(power('from=a&to=b').notes).toHaveLength(1);
    expect(power('from=' + iso(AT)).notes).toHaveLength(1);
    expect(power('at=nope&from=' + iso(AT - H) + '&to=' + iso(AT)).window).toEqual({
      from: AT - H,
      to: AT,
    });
    expect(power('').notes).toEqual([]);
  });

  it('energy custom rejects dates that do not exist', () => {
    for (const q of [
      'preset=custom&from=2026-02-31&to=2026-03-02',
      'preset=custom&from=2026-02-01&to=2026-13-02',
      'preset=custom&from=2026-00-10&to=2026-01-02',
    ])
      expect(energy(q)).toMatchObject({ period: null, window: null, notes: [expect.any(String)] });
    expect(energy('preset=custom&from=2028-02-29&to=2028-03-01').window).not.toBeNull();
  });

  it('preset=month follows the month: the range is computed at open time, near a boundary too', () => {
    // 01 Dec 2026 00:10 PKT = 30 Nov 19:10Z: month just started, range is one hour of the new month
    const justAfter = Date.UTC(2026, 10, 30, 19, 10);
    expect(parseLegacyQuery('energy', 'preset=month', justAfter).period).toBe('this_month');
    const r = trendRange('this_month', justAfter);
    expect([r.from, r.to]).toEqual([Date.UTC(2026, 10, 30, 19, 0), Date.UTC(2026, 10, 30, 20, 0)]);
    // 30 Nov 2026 23:50 PKT = 18:50Z: still November
    const before = Date.UTC(2026, 10, 30, 18, 50);
    expect(trendRange('this_month', before).from).toBe(Date.UTC(2026, 9, 31, 19, 0));
    // exactly midnight 01 Dec PKT: the new month, one hour long
    const mid = Date.UTC(2026, 10, 30, 19, 0);
    expect(trendRange('this_month', mid)).toMatchObject({ from: mid, to: mid + H, live: true });
    // the month is a live period: its last point follows the meter
    expect(trendRange('this_month', NOW).live).toBe(true);
  });

  describe('round trip of the real v1 link builders', () => {
    it('powerTrendHref', () => {
      const href = powerTrendHref({ deviceIds: ['a', 'b'], quantity: 'pf', at: AT });
      const r = power(href.split('?')[1]!);
      expect(r).toMatchObject({
        meters: ['a', 'b'],
        qty: 'pf',
        window: { from: AT - H, to: AT + H },
      });
      const h2 = powerTrendHref({ deviceIds: ['a'], from: AT - 5 * H, to: AT });
      expect(power(h2.split('?')[1]!)).toMatchObject({
        meters: ['a'],
        qty: null,
        window: { from: AT - 5 * H, to: AT },
      });
    });

    it.each(DETAIL_PERIODS.map((p) => p.key))('trendsHref period %s', (key: DetailPeriodKey) => {
      const period = resolveDetailPeriod(key, NOW, 'none', {
        from: '2026-11-03',
        to: '2026-11-09',
      });
      const href = trendsHref('e_act_del', ['a', 'b'], period);
      const r = energy(href.split('?')[1]!);
      expect(r.meters).toEqual(['a', 'b']);
      expect(r.notes).toEqual([]);
      const named: Partial<Record<DetailPeriodKey, string>> = {
        today: 'today',
        yesterday: 'yesterday',
        last_7d: 'last_7d',
        last_30d: 'last_30d',
      };
      if (named[key]) {
        expect(r.period).toBe(named[key]);
      } else if (key === 'this_month') {
        expect(r.period).toBe('this_month');
        expect(r.window).toBeNull();
      } else {
        // this_week, last_24h and custom have no v1 preset: the link carries the whole site days they touch
        expect(r.period).toBe('window');
        expect(r.window).toEqual({
          from: startOfSiteDay(period.current.from),
          to: startOfSiteDay(period.current.to - 1) + D,
        });
      }
    });
  });

  it('the strings hard-coded in e2e/v2-t1.spec.ts are the real trendsHref output', () => {
    const now = Date.parse('2026-12-03T21:16:29+05:00');
    expect(trendsHref('e_act_del', ['m02', 'm04'], resolveDetailPeriod('last_7d', now))).toBe(
      '/trends/energy?meters=m02%2Cm04&metric=e_act_del&preset=7d',
    );
    expect(
      trendsHref(
        'e_react_del',
        ['m02'],
        resolveDetailPeriod('custom', now, 'none', { from: '2026-11-24', to: '2026-11-26' }),
      ),
    ).toBe(
      '/trends/energy?meters=m02&metric=e_react_del&preset=custom&from=2026-11-24&to=2026-11-26',
    );
  });
});

describe('trendRange on the production day (F-1b)', () => {
  const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
  it('today starts at the day start, also between midnight and 06:00', () => {
    const r = trendRange('today', Date.parse('2026-12-01T22:00:00Z'), null, cut); // 03:00 PKT on 2 Dec
    expect(r.from).toBe(Date.parse('2026-12-01T01:00:00Z'));
    const noon = trendRange('today', Date.parse('2026-12-02T07:00:00Z'), null, cut);
    expect(noon.from).toBe(Date.parse('2026-12-02T01:00:00Z'));
  });
  it('yesterday and this month follow the production day and month', () => {
    const now = Date.parse('2026-12-02T07:00:00Z');
    const y = trendRange('yesterday', now, null, cut);
    expect([y.from, y.to]).toEqual([
      Date.parse('2026-12-01T01:00:00Z'),
      Date.parse('2026-12-02T01:00:00Z'),
    ]);
    expect(trendRange('this_month', now, null, cut).from).toBe(Date.parse('2026-12-01T01:00:00Z'));
  });
  it('without the calendar the cuts are at midnight, as before', () => {
    expect(trendRange('today', Date.parse('2026-12-02T07:00:00Z')).from).toBe(
      Date.parse('2026-12-01T19:00:00Z'),
    );
  });
  it('withTodayText renames only the Today option', () => {
    expect(
      withTodayText(
        [
          ['last_24h', 'Last 24 Hours'],
          ['today', 'Today'],
        ],
        'Today (since 06:00)',
      ),
    ).toEqual([
      ['last_24h', 'Last 24 Hours'],
      ['today', 'Today (since 06:00)'],
    ]);
  });
});
