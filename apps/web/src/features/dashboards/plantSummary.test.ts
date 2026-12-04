import { describe, expect, it } from 'vitest';
import { settingNumber, type HierarchyResponse } from '@qtech-ems/contracts';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { siteAxisLabel } from '@/design/charts/options';
import { buildPlantSummary, plantSummaryMode } from './plantSummary';
import { resolveGadgetSources } from './gadgets/registry';
import { sumPoints, toKw } from './gadgets/model';

const emptyH: HierarchyResponse = {
  siteId: 's',
  revision: 0,
  nodes: [],
  unassigned: [{ id: 'dx', name: 'Spare', enabled: true }],
  retired: [],
};

describe('plantSummaryMode', () => {
  it('revision 0 with no nodes is empty', () => expect(plantSummaryMode(emptyH)).toBe('empty'));
  it('no hierarchy loaded is empty', () => expect(plantSummaryMode(undefined)).toBe('empty'));
  it('a tree without any meter is no_meters', () => {
    const h = { ...emptyH, revision: 2, nodes: [testHierarchy().nodes[0]!] };
    expect(plantSummaryMode(h)).toBe('no_meters');
  });
  it('a tree with meters is ready', () => expect(plantSummaryMode(testHierarchy())).toBe('ready'));
});

describe('buildPlantSummary', () => {
  const find = (doc: ReturnType<typeof buildPlantSummary>, id: string) =>
    doc.gadgets.find((g) => g.id === id)!;

  it('derives every source from the hierarchy: site root for the site gadgets, its children for the ranking', () => {
    const doc = buildPlantSummary({ hierarchy: testHierarchy(), contractMdiKw: 1200 });
    const site = [{ kind: 'node', id: 's' }];
    for (const id of ['site-load', 'energy-today', 'peak-demand', 'power-factor', 'balance'])
      expect(find(doc, id).sources, id).toEqual(site);
    // children of the root except its total meter ("main")
    expect(find(doc, 'ranking').sources).toEqual([
      { kind: 'node', id: 'a' },
      { kind: 'node', id: 'b' },
    ]);
    expect(doc.gadgets.map((g) => g.type)).toEqual([
      'kpi',
      'energy_kpi',
      'demand_mdi',
      'power_factor',
      'fleet_health',
      'carbon',
      'energy_balance',
      'line_profile',
      'period_compare',
      'heatmap',
      'ranking',
      'recent_events',
    ]);
  });

  it('looks through supply -> transformer: the ranking lists what is below, not the supply', () => {
    const h = testHierarchy();
    const re = (id: string) => ({ ...h.nodes.find((n) => n.id === id)!, parentId: 'tx' });
    const raw = {
      ...h,
      nodes: [
        ...h.nodes.filter((n) => !['main', 'a', 'b'].includes(n.id)),
        { ...h.nodes[0]!, id: 'sup', parentId: 's', kind: 'supply', name: 'Sup', path: '/s/sup/' },
        {
          ...h.nodes[0]!,
          id: 'tx',
          parentId: 'sup',
          kind: 'transformer',
          name: 'TX',
          path: '/s/sup/tx/',
        },
        re('main'),
        re('a'),
        re('b'),
      ],
    } as HierarchyResponse;
    const doc = buildPlantSummary({ hierarchy: raw, contractMdiKw: 1200 });
    expect(find(doc, 'ranking').sources).toEqual([
      { kind: 'node', id: 'a' },
      { kind: 'node', id: 'b' },
    ]);
  });

  it('a transformer with only an incomer is a source itself, so the shares add up to the site', () => {
    const h = testHierarchy();
    const base = h.nodes[0]!;
    const raw = {
      ...h,
      nodes: [
        ...h.nodes.filter((n) => n.id !== 'main'),
        { ...base, id: 'sup', parentId: 's', kind: 'supply', name: 'Sup', path: '/s/sup/' },
        {
          ...base,
          id: 'tx2',
          parentId: 'sup',
          kind: 'transformer',
          name: 'TX2',
          path: '/s/sup/tx2/',
        },
        {
          ...base,
          id: 'inc2',
          parentId: 'tx2',
          kind: 'meter',
          name: 'Inc2',
          deviceId: 'd-inc2',
          isTotal: true,
          path: '/s/sup/tx2/inc2/',
        },
      ],
    } as HierarchyResponse;
    const ids = (
      buildPlantSummary({ hierarchy: raw, contractMdiKw: 1 }).gadgets.find(
        (g) => g.id === 'ranking',
      )!.sources as { id: string }[]
    ).map((s) => s.id);
    expect(ids).toEqual(['a', 'b', 'tx2']);
  });

  it('ranking ignores a retired-only incomer and keeps an incomer whose transformer has an empty nested one', () => {
    const h = testHierarchy();
    const base = h.nodes[0]!;
    const node = (id: string, parentId: string, kind: string, extra = {}) =>
      ({
        ...base,
        id,
        parentId,
        kind,
        name: id,
        path: `/${id}/`,
        deviceId: null,
        isTotal: false,
        ...extra,
      }) as HierarchyResponse['nodes'][number];
    const raw = {
      ...h,
      nodes: [
        ...h.nodes.filter((n) => n.id !== 'main'),
        node('sup', 's', 'supply'),
        node('txR', 'sup', 'transformer'),
        node('incR', 'txR', 'meter', { deviceId: 'd-ret', isTotal: true }),
        node('txN', 'sup', 'transformer'),
        node('incN', 'txN', 'meter', { deviceId: 'd-live', isTotal: true }),
        node('txE', 'txN', 'transformer'),
      ],
      retired: [...h.retired, { id: 'd-ret', name: 'Gone', enabled: false, nodeId: 'incR' }],
    } as HierarchyResponse;
    const ids = (
      buildPlantSummary({ hierarchy: raw, contractMdiKw: 1 }).gadgets.find(
        (g) => g.id === 'ranking',
      )!.sources as { id: string }[]
    ).map((x) => x.id);
    expect(ids).toEqual(['a', 'b', 'txN']);
  });

  it('puts the contract MDI into the gauge and the load-profile limit line', () => {
    const doc = buildPlantSummary({ hierarchy: testHierarchy(), contractMdiKw: 1200 });
    expect(find(doc, 'peak-demand').options).toEqual({ contractMdiKw: 1200 });
    expect(find(doc, 'load-profile').options.limit).toEqual({ value: 1200, label: 'Contract MDI' });
  });

  it('MDI not configured: no limit line and a null MDI', () => {
    const doc = buildPlantSummary({ hierarchy: testHierarchy(), contractMdiKw: null });
    expect(find(doc, 'peak-demand').options).toEqual({ contractMdiKw: null });
    expect(find(doc, 'load-profile').options.limit).toBeNull();
  });

  it('drops the ranking when the site has nothing below its total meter', () => {
    const h = testHierarchy();
    h.nodes = h.nodes.filter((n) => n.id === 's' || n.id === 'main');
    const doc = buildPlantSummary({ hierarchy: h, contractMdiKw: null });
    expect(doc.gadgets.some((g) => g.type === 'ranking')).toBe(false);
  });

  it('an empty hierarchy falls back to device-level gadgets (no node sources)', () => {
    const doc = buildPlantSummary({ hierarchy: emptyH, contractMdiKw: null });
    expect(doc.gadgets.map((g) => g.type)).toContain('device_status');
    expect(doc.gadgets.flatMap((g) => g.sources)).toEqual([]);
  });

  it('is a valid DashboardDoc with unique ids that fit the 12-column grid', () => {
    const doc = buildPlantSummary({ hierarchy: testHierarchy(), contractMdiKw: 900 });
    expect(new Set(doc.gadgets.map((g) => g.id)).size).toBe(doc.gadgets.length);
    const rows = doc.gadgets.reduce<number[]>((acc, g) => {
      const last = acc.length - 1;
      if (last >= 0 && acc[last]! + g.span <= 12) acc[last]! += g.span;
      else acc.push(g.span);
      return acc;
    }, []);
    expect(rows.every((r) => r === 12)).toBe(true);
  });
});

describe('resolveGadgetSources', () => {
  it('no sources means the site total meter, not every meter', () => {
    const r = resolveGadgetSources([], testHierarchy());
    expect(r.deviceIds).toEqual(['d-main']);
    expect(r.groups![0]).toMatchObject({ mode: 'total' });
  });
  it('no sources on a fleet gadget, or without a hierarchy, still reads every enabled device', () => {
    expect(resolveGadgetSources([], testHierarchy(), { allMeters: true })).toEqual({
      deviceIds: null,
      groups: null,
    });
    expect(resolveGadgetSources([])).toEqual({ deviceIds: null, groups: null });
  });
  it('a meter is never added with its ancestor: the ancestor wins', () => {
    const r = resolveGadgetSources(
      [
        { kind: 'node', id: 'm1' },
        { kind: 'node', id: 's' },
        { kind: 'device', id: 'd-main' },
      ],
      testHierarchy(),
    );
    expect(r.deviceIds).toEqual(['d-main']);
    expect(r.groups!.map((g) => g.selectionId)).toEqual(['s']);
  });
  it('a node with a total meter resolves to that meter only', () => {
    const r = resolveGadgetSources([{ kind: 'node', id: 's' }], testHierarchy());
    expect(r.deviceIds).toEqual(['d-main']);
    expect(r.groups![0]).toMatchObject({ mode: 'total', label: 'Plant' });
  });
  it('a node without one is the sum of what is below it', () => {
    const r = resolveGadgetSources([{ kind: 'node', id: 'a' }], testHierarchy());
    expect(r.groups![0]).toMatchObject({ mode: 'sum' });
    expect(r.deviceIds).toEqual(['d1', 'd2']);
  });
  it('mixes devices and nodes, de-duplicating', () => {
    const r = resolveGadgetSources(
      [
        { kind: 'device', id: 'd1' },
        { kind: 'node', id: 'a' },
      ],
      testHierarchy(),
    );
    expect(r.deviceIds).toEqual(['d1', 'd2']);
  });
  it('a node that is not in the hierarchy resolves to nothing', () => {
    const r = resolveGadgetSources([{ kind: 'node', id: 'gone' }], testHierarchy());
    expect(r.deviceIds).toEqual([]);
    expect(r.groups![0]!.mode).toBe('unknown');
  });
});

describe('helpers', () => {
  it('settingNumber accepts only a positive finite number inside {v}', () => {
    expect(settingNumber({ v: 1500 })).toBe(1500);
    for (const bad of [null, undefined, 5, '5', {}, { v: 0 }, { v: -1 }, { v: '5' }, { v: NaN }])
      expect(settingNumber(bad)).toBeNull();
  });
  it('sumPoints adds aligned series and nulls a timestamp any series misses', () => {
    expect(
      sumPoints([
        [
          [1, 1],
          [2, 2],
          [3, null],
        ],
        [
          [1, 10],
          [2, null],
          [3, 30],
        ],
      ]),
    ).toEqual([
      [1, 11],
      [2, null],
      [3, null],
    ]);
  });
  it('toKw converts W and MW and refuses an unknown unit', () => {
    expect(toKw(1500, 'W')).toBe(1.5);
    expect(toKw(2, 'MW')).toBe(2000);
    expect(toKw(7, 'kW')).toBe(7);
    expect(toKw(7, 'A')).toBeNull();
  });
  it('siteAxisLabel is Asia/Karachi time whatever the browser zone', () => {
    // 2026-12-03 00:00 PKT = 2026-12-02T19:00Z
    expect(siteAxisLabel(Date.parse('2026-12-02T19:00:00Z'))).toBe('3 Dec');
    expect(siteAxisLabel(Date.parse('2026-12-02T11:00:00Z'))).toBe('16:00');
    expect(siteAxisLabel(Date.parse('2026-12-02T11:30:00Z'))).toBe('16:30');
  });
});
