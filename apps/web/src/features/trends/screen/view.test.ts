import { describe, expect, it } from 'vitest';
import { DEFAULT_CALENDAR_RULE, TrendDocSchema } from '@qtech-ems/contracts';
import {
  docToView,
  isRouteQuestion,
  lastNight,
  parseView,
  rangeOf,
  routeView,
  viewSearch,
  viewToDoc,
  type View,
} from './view';

const CUT = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
const at = (iso: string) => Date.parse(iso);

describe('the view lives in the URL', () => {
  it('a route with no query is its own question, and writes nothing back', () => {
    for (const id of ['site-load', 'site-voltage', 'current-phase', 'pf-reactive', 'demand-mdi'])
      expect(viewSearch(parseView(`/trends/${id}`, ''), id).toString()).toBe('');
    expect(parseView('/trends/energy-meter', '')).toMatchObject({
      q: 'energy',
      src: '@each',
      period: 'last_7d',
    });
    expect(parseView('/trends/site-voltage', '')).toMatchObject({ q: 'voltage', phases: true });
  });

  it('round-trips every part of the sentence and its options', () => {
    const view: View = {
      ...routeView('new'),
      src: 'dev:m1',
      q: 'current',
      more: [
        { src: 'area-1', q: '' },
        { src: '=', q: 'pf' },
      ],
      ago: ['1d', '1w'],
      period: 'window',
      win: { from: at('2026-12-01T00:00:00Z'), to: at('2026-12-02T00:00:00Z') },
      phases: true,
      thd: true,
      reactive: true,
      band: true,
      oneAxis: true,
      live: false,
      mark: 990,
      alarm: { from: at('2026-12-01T01:00:00Z'), to: at('2026-12-01T02:00:00Z') },
    };
    const back = parseView('/trends/new', viewSearch(view, 'new'));
    expect(back).toEqual(view);
  });

  it('keeps the ui and fixture flags and drops junk without an error', () => {
    const q = viewSearch(routeView('new'), 'new', new URLSearchParams('fixture=mockup'));
    expect(q.get('fixture')).toBe('mockup');
    const v = parseView('/trends/new', '?for=%3Cx%3E&q=%20&add=oops&ago=9y&r=never&grain=month');
    expect(v).toEqual(routeView('new'));
  });

  it('a changed question leaves a ready-made route; range and options do not', () => {
    expect(isRouteQuestion({ ...routeView('site-load'), period: 'today' }, 'site-load')).toBe(true);
    expect(isRouteQuestion({ ...routeView('site-load'), q: 'pf' }, 'site-load')).toBe(false);
  });
});

describe('old links keep working', () => {
  it('a legacy power link: meters, quantity and window', () => {
    const v = parseView('/trends/new', '?meters=m1,m2&qty=v');
    expect(v).toMatchObject({ src: 'dev:m1', q: 'voltage', more: [{ src: 'dev:m2', q: '' }] });
  });

  it('an alarm link keeps its window, setpoint and alarm span', () => {
    const from = at('2026-12-01T00:00:00Z');
    const v = parseView(
      '/trends/demand-mdi',
      `?from=${from}&to=${from + 3_600_000}&start=${from + 1000}&end=${from + 2000}&mark=990`,
    );
    expect(v).toMatchObject({ q: 'demand', period: 'window', mark: 990 });
    expect(v.win).toEqual({ from, to: from + 3_600_000 });
    expect(v.alarm).toEqual({ from: from + 1000, to: from + 2000 });
  });

  it('an explorer link (n, p, t) opens the same selection', () => {
    expect(parseView('/trends/new', '?n=air-m1&t=v_an,v_bn,v_cn')).toMatchObject({
      src: 'air-m1',
      q: 'voltage',
      phases: true,
      more: [],
    });
    expect(parseView('/trends/new', '?n=air-m1,unassigned:u1&t=p_total,pf_total&r=today'))
      .toMatchObject({
        src: 'air-m1',
        q: 'power',
        period: 'today',
        more: [
          { src: 'air-m1', q: 'pf' },
          { src: 'dev:u1', q: '' },
          { src: 'dev:u1', q: 'pf' },
        ],
      });
    expect(parseView('/trends/new', '?p=demand-mdi')).toMatchObject({ q: 'demand', src: '' });
  });

  it('an explorer link that cannot be read opens the default, never nothing', () => {
    const v = parseView('/trends/new', '?n=%3C%3E&p=nope&t=%20');
    expect(v).toMatchObject({ src: '', q: 'power', more: [], fallback: true });
  });
});

describe('ranges', () => {
  const now = at('2026-12-02T07:00:00Z'); // 12:00 PKT

  it('Today starts at 06:00, the production day', () => {
    expect(rangeOf('today', now, null, CUT).from).toBe(at('2026-12-02T01:00:00Z'));
    expect(rangeOf('yesterday', now, null, CUT)).toMatchObject({
      from: at('2026-12-01T01:00:00Z'),
      to: at('2026-12-02T01:00:00Z'),
      live: false,
    });
  });

  it('follows a calendar change', () => {
    const cut = { ...CUT, rules: [{ ...DEFAULT_CALENDAR_RULE, dayStart: '07:00' }] };
    expect(rangeOf('today', now, null, cut).from).toBe(at('2026-12-02T02:00:00Z'));
  });

  it('last night is 22:00 to 06:00 of the latest night that ended', () => {
    expect(lastNight(now)).toEqual({
      from: at('2026-12-01T17:00:00Z'),
      to: at('2026-12-02T01:00:00Z'),
    });
    // 03:00 PKT: tonight is still running
    expect(lastNight(at('2026-12-01T22:00:00Z')).to).toBe(at('2026-12-01T01:00:00Z'));
  });
});

describe('saved trends', () => {
  const series = [{ source: { kind: 'node' as const, id: 'site' }, tagKey: 'p_total', axis: 'left' as const }];

  it('saves a doc the API accepts and opens it again exactly', () => {
    const view: View = { ...routeView('new'), period: 'today', reactive: true };
    const doc = viewToDoc(view, series)!;
    expect(TrendDocSchema.safeParse(doc).success).toBe(true);
    expect(docToView(doc, 'site', 'id1').view).toEqual({ ...view, doc: 'id1' });
  });

  it('a trend saved by the explorer (node sources, mixed tags, axis titles) opens editable', () => {
    const doc = TrendDocSchema.parse({
      schemaVersion: 1,
      series: [
        { source: { kind: 'node', id: 'site' }, tagKey: 'p_total', axis: 'left' },
        { source: { kind: 'node', id: 'prod' }, tagKey: 'p_total', axis: 'left' },
        { source: { kind: 'device', id: 'm2' }, tagKey: 'pf_total', axis: 'right' },
      ],
      period: 'last_7d',
      live: false,
      yAxes: { left: 'kW', right: '' },
    });
    const opened = docToView(doc, 'site', 'id2');
    expect(opened.notes).toEqual([]);
    expect(opened.view).toMatchObject({
      src: '',
      q: 'power',
      more: [
        { src: 'prod', q: 'power' },
        { src: 'dev:m2', q: 'pf' },
      ],
      period: 'last_7d',
      doc: 'id2',
    });
  });

  it('says what of a stored doc it does not draw', () => {
    const doc = TrendDocSchema.parse({
      schemaVersion: 1,
      series: [{ source: { kind: 'device', id: 'm1' }, tagKey: 'p_total', style: 'step' }],
      compare: 'previous',
      showQuality: true,
    });
    expect(docToView(doc, 'site', 'x').notes).toHaveLength(3);
  });
});
