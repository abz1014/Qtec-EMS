import { describe, expect, it } from 'vitest';
import {
  DashboardDocSchema,
  GADGET_TYPES,
  parseDashboardDoc,
  resolvePeriod,
  safeParseDashboardDoc,
  startOfSiteWeek,
  toSiteIso,
} from '@qtech-ems/contracts';

const gadget = {
  id: 'g1',
  type: 'kpi',
  title: 'Total power',
  span: 3,
  sources: [{ kind: 'device', id: 'd1' }],
  measurement: 'p_total',
  period: 'last_24h',
  compare: 'none',
  options: {},
};
const doc = { id: 'd', name: 'Plant', schemaVersion: 1, gadgets: [gadget] };

describe('DashboardDoc v1 schema', () => {
  it('accepts a valid document and applies defaults', () => {
    const parsed = parseDashboardDoc({
      ...doc,
      gadgets: [{ id: 'g', type: 'ranking', title: 'T', span: 6 }],
    });
    const g = parsed.gadgets[0]!;
    expect(g.sources).toEqual([]);
    expect(g.period).toBe('today_over_yesterday');
    expect(g.compare).toBe('none');
    expect(g.options).toEqual({});
  });

  it('round-trips through JSON', () => {
    const parsed = parseDashboardDoc(doc);
    expect(parseDashboardDoc(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it('accepts every registered gadget type and span preset', () => {
    for (const type of GADGET_TYPES)
      for (const span of [3, 4, 5, 6, 12])
        expect(
          safeParseDashboardDoc({ ...doc, gadgets: [{ ...gadget, type, span }] }).success,
        ).toBe(true);
  });

  it.each([
    ['wrong schema version', { ...doc, schemaVersion: 2 }],
    ['empty name', { ...doc, name: '  ' }],
    ['unknown gadget type', { ...doc, gadgets: [{ ...gadget, type: 'pie' }] }],
    ['span outside the presets', { ...doc, gadgets: [{ ...gadget, span: 7 }] }],
    ['unknown period', { ...doc, gadgets: [{ ...gadget, period: 'forever' }] }],
    ['unknown compare mode', { ...doc, gadgets: [{ ...gadget, compare: 'yoy' }] }],
    [
      'unknown source kind',
      { ...doc, gadgets: [{ ...gadget, sources: [{ kind: 'x', id: 'a' }] }] },
    ],
    [
      'empty source id',
      { ...doc, gadgets: [{ ...gadget, sources: [{ kind: 'device', id: '' }] }] },
    ],
    ['duplicate gadget ids', { ...doc, gadgets: [gadget, { ...gadget }] }],
  ])('rejects %s', (_n, bad) => {
    expect(safeParseDashboardDoc(bad).success).toBe(false);
  });

  it('reports the path of a duplicate id', () => {
    const r = DashboardDocSchema.safeParse({ ...doc, gadgets: [gadget, { ...gadget }] });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]?.path).toEqual(['gadgets', 1, 'id']);
  });

  it('accepts node sources as a placeholder', () => {
    expect(
      safeParseDashboardDoc({
        ...doc,
        gadgets: [{ ...gadget, sources: [{ kind: 'node', id: 'n1' }] }],
      }).success,
    ).toBe(true);
  });
});

// 2026-12-02 is a Wednesday. 11:25 UTC = 16:25 Asia/Karachi.
const NOW = Date.parse('2026-12-02T11:25:00Z');
const iso = (ms: number) => toSiteIso(ms);

describe('period presets (Asia/Karachi)', () => {
  it('today over yesterday: hourly axis, compare, current hour in progress', () => {
    const p = resolvePeriod('today_over_yesterday', NOW);
    expect(iso(p.current.from)).toBe('2026-12-02T00:00:00+05:00');
    expect(iso(p.current.to)).toBe('2026-12-03T00:00:00+05:00');
    expect(p.previous && iso(p.previous.from)).toBe('2026-12-01T00:00:00+05:00');
    expect(p.previous && iso(p.previous.to)).toBe('2026-12-02T00:00:00+05:00');
    expect(p.grain).toBe('hour');
    expect(p.buckets).toHaveLength(24);
    expect(p.inProgressIndex).toBe(16);
    expect(p.label).toBe('Today over yesterday');
  });

  it('uses site midnight, not UTC midnight, around the date line', () => {
    // 20:30 UTC on 1 Dec is already 01:30 on 2 Dec in Karachi.
    const p = resolvePeriod('today_over_yesterday', Date.parse('2026-12-01T20:30:00Z'));
    expect(iso(p.current.from)).toBe('2026-12-02T00:00:00+05:00');
    expect(p.inProgressIndex).toBe(1);
  });

  it('this week over last week: Monday start, seven day buckets', () => {
    const p = resolvePeriod('week_over_week', NOW);
    expect(iso(p.current.from)).toBe('2026-11-30T00:00:00+05:00');
    expect(p.buckets).toHaveLength(7);
    expect(p.previous && iso(p.previous.from)).toBe('2026-11-23T00:00:00+05:00');
    expect(p.inProgressIndex).toBe(2); // Wednesday
  });

  it('week starts Monday even when now is Sunday evening', () => {
    const sun = Date.parse('2026-12-06T18:00:00Z'); // Sun 23:00 PKT
    expect(iso(startOfSiteWeek(sun))).toBe('2026-11-30T00:00:00+05:00');
  });

  it('last 24 h ends at the current hour boundary', () => {
    const p = resolvePeriod('last_24h', NOW);
    expect(p.buckets).toHaveLength(24);
    expect(iso(p.current.to)).toBe('2026-12-02T17:00:00+05:00');
    expect(p.inProgressIndex).toBe(23);
    expect(p.previous).toBeNull();
  });

  it('last 7 d and 30 d cover whole site days including today', () => {
    expect(resolvePeriod('last_7d', NOW).buckets).toHaveLength(7);
    const p30 = resolvePeriod('last_30d', NOW);
    expect(p30.buckets).toHaveLength(30);
    expect(iso(p30.current.from)).toBe('2026-11-03T00:00:00+05:00');
  });

  it('this month runs to the end of the month and compare=previous adds last month', () => {
    const p = resolvePeriod('this_month', NOW, 'previous');
    expect(iso(p.current.from)).toBe('2026-12-01T00:00:00+05:00');
    expect(iso(p.current.to)).toBe('2027-01-01T00:00:00+05:00');
    expect(p.buckets).toHaveLength(31);
    expect(p.previous && iso(p.previous.from)).toBe('2026-11-01T00:00:00+05:00');
  });
});
