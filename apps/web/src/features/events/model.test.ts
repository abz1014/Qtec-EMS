import { describe, expect, it } from 'vitest';
import type { EventItem } from '@/shared/api/types';
import {
  dayHeading,
  detailSummary,
  fmtDurationMs,
  flattenPages,
  fmtEventTime,
  groupByDay,
  kindMeta,
  kindOptions,
  prettyDetail,
  siteDay,
} from './model';

const ev = (id: string, time: string, kind = 'comm_fail'): EventItem => ({
  id,
  time,
  deviceId: 'a',
  kind,
  detail: {},
});

describe('kinds', () => {
  it('maps known kinds to severities', () => {
    expect(kindMeta('comm_fail').severity).toBe('bad');
    expect(kindMeta('comm_restored').severity).toBe('good');
    expect(kindMeta('counter_reset').severity).toBe('warn');
    expect(kindMeta('config_changed').severity).toBe('info');
  });
  it('degrades gracefully for unknown kinds', () => {
    expect(kindMeta('fan_stalled')).toMatchObject({ label: 'Fan stalled', severity: 'idle' });
  });
  it('lists known kinds first, then unseen ones once', () => {
    const k = kindOptions(['zeta', 'comm_fail', 'alpha', 'zeta']);
    expect(k.slice(-2)).toEqual(['alpha', 'zeta']);
    expect(k[0]).toBe('comm_fail');
  });
});

describe('paging', () => {
  it('flattens pages in order and drops overlapping ids', () => {
    const out = flattenPages([
      { items: [ev('1', '2026-12-02T10:00:00Z'), ev('2', '2026-12-02T09:00:00Z')] },
      { items: [ev('2', '2026-12-02T09:00:00Z'), ev('3', '2026-12-02T08:00:00Z')] },
    ]);
    expect(out.map((e) => e.id)).toEqual(['1', '2', '3']);
    expect(flattenPages(undefined)).toEqual([]);
  });
});

describe('site time', () => {
  it('groups by Karachi day, not UTC day', () => {
    // 19:30Z on the 1st is 00:30 PKT on the 2nd
    expect(siteDay('2026-12-01T19:30:00Z')).toBe('2026-12-02');
    const g = groupByDay([
      ev('1', '2026-12-02T10:00:00Z'),
      ev('2', '2026-12-01T19:30:00Z'),
      ev('3', '2026-12-01T10:00:00Z'),
    ]);
    expect(g.map((x) => [x.day, x.items.length])).toEqual([
      ['2026-12-02', 2],
      ['2026-12-01', 1],
    ]);
  });
  it('formats time in PKT and labels today and yesterday', () => {
    expect(fmtEventTime('2026-12-02T09:56:14.482000Z')).toBe('14:56:14');
    const now = Date.parse('2026-12-02T10:00:00Z');
    expect(dayHeading('2026-12-02', now)).toMatch(/^Today, /);
    expect(dayHeading('2026-12-01', now)).toMatch(/^Yesterday, /);
    expect(dayHeading('2026-11-20', now)).not.toMatch(/Today|Yesterday/);
  });
});

describe('detail', () => {
  it('summarises scalar fields and skips nested and long values', () => {
    expect(
      detailSummary({ reason: 'timeout', retries: 3, nested: { a: 1 }, path: 'x'.repeat(60) }),
    ).toBe('reason: timeout, retries: 3');
    expect(detailSummary({})).toBe('');
  });
  it('pretty-prints JSON', () => {
    expect(prettyDetail({ a: 1 })).toBe('{\n  "a": 1\n}');
  });
});

describe('offline duration', () => {
  it('formats offline_ms as a readable duration', () => {
    expect(fmtDurationMs(1959)).toBe('2 s');
    expect(fmtDurationMs(63000)).toBe('1 min 3 s');
    expect(fmtDurationMs(7500000)).toBe('2 h 5 min');
    expect(detailSummary({ offline_ms: 27000 })).toBe('offline for 27 s');
  });
});
