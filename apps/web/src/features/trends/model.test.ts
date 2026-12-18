import { describe, expect, it } from 'vitest';
import { DEFAULT_CALENDAR_RULE } from '@qtech-ems/contracts';
import type { Trend } from '@/shared/api/types';
import { powerTrendHref } from './link';
import {
  buildSeries,
  centredRange,
  fromDateTimeInput,
  parseInstant,
  rangeProblem,
  toDateTimeInput,
  trendCsv,
  unionTimes,
  windowRange,
} from './model';

const T0 = Date.UTC(2026, 11, 2, 19, 0); // 2026-12-03 00:00 in Asia/Karachi
const pt = (i: number, avg: number | null) => ({
  ts: new Date(T0 + i * 60_000).toISOString(),
  avg,
  min: avg,
  max: avg,
  nGood: avg === null ? 0 : 1,
});
const trend = (id: string, vals: Array<number | null>, unit: string | null = 'kW'): Trend => ({
  deviceId: id,
  tagKey: 'p_total',
  unit,
  from: '',
  to: '',
  resolution: '1m',
  points: vals.map((v, i) => pt(i, v)),
});

describe('windowRange', () => {
  const now = T0 + 10 * 3_600_000; // 10:00 site time
  it('rolling windows end now', () => {
    expect(windowRange('1h', now)).toEqual({ from: now - 3_600_000, to: now });
    expect(windowRange('30d', now).to - windowRange('30d', now).from).toBe(30 * 86_400_000);
  });
  it('today runs from site midnight, yesterday is the whole previous site day', () => {
    expect(windowRange('today', now)).toEqual({ from: T0, to: now });
    expect(windowRange('yesterday', now)).toEqual({ from: T0 - 86_400_000, to: T0 });
  });
  it('centres an event window +/- 1 h', () => {
    expect(centredRange(now)).toEqual({ from: now - 3_600_000, to: now + 3_600_000 });
  });
});

describe('site time inputs', () => {
  it('round-trips datetime-local values in Asia/Karachi', () => {
    expect(toDateTimeInput(T0)).toBe('2026-12-03T00:00');
    expect(fromDateTimeInput('2026-12-03T00:00')).toBe(T0);
    expect(fromDateTimeInput('nope')).toBeNull();
  });
  it('validates a custom range', () => {
    expect(rangeProblem(null)).toMatch(/valid/);
    expect(rangeProblem({ from: 5, to: 5 })).toMatch(/after/);
    expect(rangeProblem({ from: 0, to: 61 * 86_400_000 })).toMatch(/60 days/);
    expect(rangeProblem({ from: 0, to: 86_400_000 })).toBeNull();
  });
  it('reads epoch and ISO instants', () => {
    expect(parseInstant(String(T0))).toBe(T0);
    expect(parseInstant(new Date(T0).toISOString())).toBe(T0);
    expect(parseInstant('x')).toBeNull();
    expect(parseInstant(null)).toBeNull();
  });
});

describe('powerTrendHref', () => {
  it('builds an event deep link', () => {
    const h = powerTrendHref({ deviceIds: ['a', 'b'], quantity: 'kw', at: T0 });
    const u = new URL(h, 'http://x');
    expect(u.pathname).toBe('/trends/power');
    expect(u.searchParams.get('meters')).toBe('a,b');
    expect(u.searchParams.get('at')).toBe(new Date(T0).toISOString());
  });
});

describe('buildSeries', () => {
  it('draws a single meter as is and finds latest and peak', () => {
    const s = buildSeries(
      { id: 'a', name: 'A', deviceIds: ['a'] },
      new Map([['a', trend('a', [1, 5, 3, null])]]),
      'kW',
    );
    expect(s.latest).toEqual({ ts: T0 + 2 * 60_000, value: 3 });
    expect(s.max).toBe(5);
    expect(s.points).toHaveLength(4);
  });
  it('sums a group per timestamp and leaves a gap when a meter has none', () => {
    const s = buildSeries(
      { id: 'g', name: 'G', deviceIds: ['a', 'b'] },
      new Map([
        ['a', trend('a', [1, 2, 3])],
        ['b', trend('b', [10, null, 30])],
      ]),
      'kW',
    );
    expect(s.points.map((p) => p[1])).toEqual([11, null, 33]);
  });
  it('a group with a meter that returned nothing is entirely blank', () => {
    const s = buildSeries(
      { id: 'g', name: 'G', deviceIds: ['a', 'b'] },
      new Map<string, Trend | undefined>([
        ['a', trend('a', [1, 2])],
        ['b', undefined],
      ]),
      'kW',
    );
    expect(s.missing).toEqual(['b']);
    expect(s.latest).toBeNull();
  });
});

describe('trendCsv', () => {
  const a = buildSeries(
    { id: 'a', name: 'Main, Incomer', deviceIds: ['a'] },
    new Map([['a', trend('a', [1.5, 2.5, null])]]),
    'kW',
  );
  const b = buildSeries(
    { id: 'b', name: 'Compressor', deviceIds: ['b'] },
    new Map([['b', trend('b', [7, 8, 9])]]),
    'kW',
  );
  it('has one row per distinct timestamp, matching the points shown', () => {
    const rows = trendCsv([a, b], 'power').trim().split('\r\n');
    expect(rows).toHaveLength(1 + unionTimes([a, b]).length);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toBe('time (Asia/Karachi),"Main, Incomer power (kW)",Compressor power (kW)');
    expect(rows[1]).toBe('2026-12-03T00:00:00+05:00,1.5,7');
    expect(rows[3]).toBe('2026-12-03T00:02:00+05:00,,9');
  });
});

describe('windowRange on the production day (F-1b)', () => {
  const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
  it('today runs from the day start to now; yesterday is the previous production day', () => {
    const now = Date.parse('2026-12-02T10:30:00Z'); // 15:30 PKT
    expect(windowRange('today', now, cut)).toEqual({
      from: Date.parse('2026-12-02T01:00:00Z'),
      to: now,
    });
    expect(windowRange('yesterday', now, cut)).toEqual({
      from: Date.parse('2026-12-01T01:00:00Z'),
      to: Date.parse('2026-12-02T01:00:00Z'),
    });
  });
  it('between midnight and 06:00 today still belongs to the day that began yesterday', () => {
    const now = Date.parse('2026-12-01T22:00:00Z'); // 03:00 PKT on 2 Dec
    expect(windowRange('today', now, cut).from).toBe(Date.parse('2026-12-01T01:00:00Z'));
  });
  it('without the calendar and for rolling windows nothing changes', () => {
    const now = Date.parse('2026-12-02T10:30:00Z');
    expect(windowRange('today', now).from).toBe(Date.parse('2026-12-01T19:00:00Z'));
    expect(windowRange('24h', now, cut)).toEqual(windowRange('24h', now));
  });
});
