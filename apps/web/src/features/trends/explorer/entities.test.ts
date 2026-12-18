import { describe, expect, it } from 'vitest';
import { TrendDocSchema, type HierarchyResponse } from '@qtech-ems/contracts';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import {
  docToExplorer,
  explorerToDoc,
  isSiteSelection,
  resolveEntities,
  selFromDevices,
  siteRoot,
} from './entities';

const h: HierarchyResponse = testHierarchy();

describe('isSiteSelection / siteRoot', () => {
  it('an empty selection and the site node alone are the site', () => {
    expect(siteRoot(h)!.id).toBe('s');
    expect(isSiteSelection([], h)).toBe(true);
    expect(isSiteSelection(['s'], h)).toBe(true);
    expect(isSiteSelection(['m1'], h)).toBe(false);
    expect(isSiteSelection(['s', 'm1'], h)).toBe(false);
  });
});

describe('resolveEntities: nothing is ever summed', () => {
  it('the site is read through its Total meter (node:), a meter directly (dev:)', () => {
    const r = resolveEntities([], h);
    expect(r.entities).toEqual([
      { key: 'node:s', name: 'Plant', kind: 'node', id: 's', deviceId: 'd-main' },
    ]);
    const m = resolveEntities(['m1', 'unassigned:dx'], h);
    expect(m.entities.map((e) => [e.kind, e.id, e.deviceId])).toEqual([
      ['device', 'd1', 'd1'],
      ['device', 'dx', 'dx'],
    ]);
  });
  it('an area with a Total meter is that meter; one without is left out with a note', () => {
    expect(resolveEntities(['b'], h).entities[0]).toMatchObject({
      kind: 'node',
      id: 'b',
      deviceId: 'd4',
    });
    const sum = resolveEntities(['a'], h);
    expect(sum.entities).toEqual([]);
    expect(sum.notes[0]).toMatch(/no total meter/);
  });
  it('a retired meter is never plotted; a removed node says so', () => {
    const r = resolveEntities(['m3', 'gone'], h);
    expect(r.entities).toEqual([]);
    expect(r.notes.join(' ')).toMatch(/retired/);
    expect(r.notes.join(' ')).toMatch(/no longer exists/);
  });
  it('the same meter twice is one series', () => {
    expect(resolveEntities(['m1', 'm1'], h).entities).toHaveLength(1);
  });
});

describe('selFromDevices (an old meters= link)', () => {
  it('maps placed, unassigned, retired and unknown devices', () => {
    expect(selFromDevices(['d1', 'dx', 'd3', 'nope'], h)).toEqual({
      sel: ['m1', 'unassigned:dx'],
      dropped: 2,
    });
  });
});

describe('saved trend <-> explorer', () => {
  const doc = (over: Record<string, unknown>) =>
    TrendDocSchema.parse({ schemaVersion: 1, ...over });
  const series = [
    { source: { kind: 'device', id: 'd1' }, tagKey: 'p_total' },
    { source: { kind: 'device', id: 'd1' }, tagKey: 'q_total' },
    { source: { kind: 'node', id: 'b' }, tagKey: 'p_total' },
    { source: { kind: 'node', id: 'b' }, tagKey: 'q_total' },
  ];
  it('a meters x parameters doc opens in the explorer', () => {
    const s = docToExplorer(doc({ series, period: 'last_7d' }), h)!;
    expect(s).toMatchObject({
      sel: ['m1', 'b'],
      tags: ['p_total', 'q_total'],
      range: 'last_7d',
      win: null,
    });
  });
  it('a doc the explorer cannot show whole is not editable there', () => {
    expect(docToExplorer(doc({ series: [{ ...series[0], label: 'x' }] }), h)).toBeNull();
    expect(docToExplorer(doc({ series: [{ ...series[0], style: 'step' }] }), h)).toBeNull();
    expect(docToExplorer(doc({ series, compare: 'previous' }), h)).toBeNull();
    expect(docToExplorer(doc({ series: [series[0], series[3]] }), h)).toBeNull(); // not a full grid
    expect(docToExplorer(doc({ series: [series[0]], period: 'this_week' }), h)).toBeNull();
    expect(
      docToExplorer(
        doc({ series: [{ source: { kind: 'device', id: 'zz' }, tagKey: 'p_total' }] }),
        h,
      ),
    ).toBeNull();
  });
  it('round trip: what the explorer stores opens as it was, the second unit on the right axis', () => {
    const win = {
      from: Date.parse('2026-12-03T07:36:00Z'),
      to: Date.parse('2026-12-03T09:36:00Z'),
    };
    const stored = explorerToDoc({
      series: [
        { kind: 'device', id: 'd1', tag: 'p_total', unit: 'kW' },
        { kind: 'device', id: 'd1', tag: 'q_total', unit: 'kvar' },
      ],
      range: 'window',
      win,
      axisUnits: ['kW', 'kvar'],
      axisOf: [0, 1],
    })!;
    expect(stored.series.map((s) => s.axis)).toEqual(['left', 'right']);
    expect(stored.yAxes).toEqual({ left: 'kW', right: 'kvar' });
    expect(stored.live).toBe(false);
    const back = docToExplorer(TrendDocSchema.parse(JSON.parse(JSON.stringify(stored))), h)!;
    expect(back).toMatchObject({ sel: ['m1'], tags: ['p_total', 'q_total'], range: 'window', win });
  });
  it('nothing to save: no series, or a window without a window', () => {
    expect(
      explorerToDoc({ series: [], range: 'today', win: null, axisUnits: [], axisOf: [] }),
    ).toBeNull();
    expect(
      explorerToDoc({
        series: [{ kind: 'device', id: 'd1', tag: 'p_total', unit: 'kW' }],
        range: 'window',
        win: null,
        axisUnits: ['kW'],
        axisOf: [0],
      }),
    ).toBeNull();
  });
  it('a running period of analog series follows the live reading; energy never does', () => {
    const live = explorerToDoc({
      series: [{ kind: 'device', id: 'd1', tag: 'p_total', unit: 'kW' }],
      range: 'last_24h',
      win: null,
      axisUnits: ['kW'],
      axisOf: [0],
    })!;
    expect(live.live).toBe(true);
    const kwh = explorerToDoc({
      series: [{ kind: 'device', id: 'd1', tag: 'e_act_del', unit: 'kWh' }],
      range: 'last_24h',
      win: null,
      axisUnits: ['kWh'],
      axisOf: [0],
    })!;
    expect(kwh.live).toBe(false);
  });
});
