import { describe, expect, it } from 'vitest';
import type { EventItem } from '@/shared/api/types';
import {
  dayHeading,
  describeEvent,
  fmtDurationMs,
  flattenPages,
  fmtEventTime,
  groupByDay,
  kindMeta,
  kindOptions,
  groupRuns,
  periodCutoff,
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

  it('always returns newest first, even if the API pages are out of order', () => {
    const out = flattenPages([
      { items: [ev('a', '2026-12-03T09:39:20Z'), ev('b', '2026-12-03T09:41:36Z')] },
      { items: [ev('c', '2026-12-03T09:41:36Z'), ev('d', '2026-12-03T08:00:00Z')] },
    ]);
    expect(out.map((e) => e.id)).toEqual(['b', 'c', 'a', 'd']);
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

describe('plain-language text', () => {
  it('turns a timeout into a cause and an action, without raw detail', () => {
    const t = describeEvent('comm_fail', { reason: 'timeout', retries: 3, path: 'C:\\x.json' });
    expect(t).toEqual({ cause: 'Link timeouts', action: 'Check the gateway cable.' });
    expect(JSON.stringify(t)).not.toMatch(/json|retries/);
  });
  it('falls back to a generic action for unknown reasons and kinds', () => {
    expect(describeEvent('comm_fail', { reason: 'weird' }).action).toMatch(/power and cable/);
    expect(describeEvent('fan_stalled', { x: 1 })).toEqual({ cause: null, action: null });
  });
  it('formats downtime', () => {
    expect(describeEvent('comm_restored', { downtime_s: 75 }).cause).toBe(
      'Was offline for 1 min 15 s',
    );
    expect(describeEvent('comm_restored', { offline_ms: 27000 }).cause).toBe(
      'Was offline for 27 s',
    );
  });
});

describe('offline duration', () => {
  it('formats a duration', () => {
    expect(fmtDurationMs(1959)).toBe('2 s');
    expect(fmtDurationMs(63000)).toBe('1 min 3 s');
    expect(fmtDurationMs(7500000)).toBe('2 h 5 min');
  });
});

describe('groupRuns', () => {
  const at = (min: number, kind = 'comm_fail', deviceId = 'a'): EventItem => ({
    id: `${kind}-${deviceId}-${min}`,
    time: new Date(Date.UTC(2026, 11, 2, 12, 0) - min * 60_000).toISOString(),
    deviceId,
    kind,
    detail: {},
  });
  it('groups consecutive same kind+device events within the window', () => {
    const runs = groupRuns([at(0), at(10), at(20), at(30)]);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.items).toHaveLength(4);
  });
  it('splits on a different kind, device, or a gap beyond the window', () => {
    expect(groupRuns([at(0), at(5, 'comm_restored'), at(10)])).toHaveLength(3);
    expect(groupRuns([at(0), at(5, 'comm_fail', 'b')])).toHaveLength(2);
    expect(groupRuns([at(0), at(45)])).toHaveLength(2);
  });
});

describe('periodCutoff', () => {
  it('returns null for all time and a past instant otherwise', () => {
    expect(periodCutoff('all', 1000)).toBeNull();
    expect(periodCutoff('1h', 4_000_000)).toBe(400_000);
  });
});
