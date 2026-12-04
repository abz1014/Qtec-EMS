import { describe, expect, it } from 'vitest';
import {
  describeSource,
  isBalanceable,
  pruneNested,
  resolvedDeviceIds,
  resolveSources,
} from './resolveSources';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import { testHierarchy } from './fixtures';

const h = testHierarchy();
const one = (id: string) => resolveSources([id], h)[0]!;

describe('resolveSources', () => {
  it('resolves a node with an is_total meter to that meter', () => {
    const r = one('s');
    expect(r.mode).toBe('total');
    expect(r.deviceIds).toEqual(['d-main']);
    expect(describeSource(r)).toBe('total meter');
  });
  it('resolves a node without a total to the sum of its children, recursing', () => {
    const r = one('a');
    expect(r.mode).toBe('sum');
    // d3 is retired: never part of a sum
    expect(r.deviceIds).toEqual(['d1', 'd2']);
    expect(r.meterCount).toBe(2);
    expect(describeSource(r)).toBe('sum of 2 meters');
  });
  it('a child with its own total contributes only that total', () => {
    expect(one('b')).toMatchObject({ mode: 'total', deviceIds: ['d4'] });
  });
  it('resolves a meter to its device', () => {
    expect(one('m1')).toMatchObject({ mode: 'device', deviceIds: ['d1'] });
  });
  it('a retired meter picked alone is read on its own (single-device read) and marked retired', () => {
    expect(one('a').retiredDeviceIds).toEqual([]);
    for (const id of ['retired:m3', 'm3']) {
      expect(resolveSources([id], h)[0]).toMatchObject({
        mode: 'device',
        deviceIds: ['d3'],
        meterCount: 1,
        retiredDeviceIds: ['d3'],
      });
    }
  });
  it('inside a multi-source selection a retired meter is excluded, with the retired reason', () => {
    const r = resolveSources(['m1', 'retired:m3'], h);
    expect(r[0]).toMatchObject({ mode: 'device', deviceIds: ['d1'] });
    expect(r[1]).toMatchObject({
      mode: 'empty',
      deviceIds: [],
      retiredDeviceIds: [],
      retiredExcluded: true,
    });
    expect(describeSource(r[1]!)).toBe('Retired meter: not counted in totals');
    expect(describeSource(r[1]!)).not.toMatch(/no meters/);
    // the caller can decide per source (gadgets with exactly one source)
    expect(resolveSources(['m1', 'm3'], h, { aloneRetired: true })[1]).toMatchObject({
      deviceIds: ['d3'],
    });
  });
  it('resolves unassigned devices', () => {
    expect(resolveSources(['unassigned:dx'], h)[0]).toMatchObject({
      label: 'Spare Meter',
      mode: 'device',
      deviceIds: ['dx'],
    });
  });
  it('reports empty and unknown selections', () => {
    const empty = { ...h, nodes: [...h.nodes, { ...h.nodes[2]!, id: 'e', name: 'Empty' }] };
    expect(resolveSources(['e'], empty)[0]!.mode).toBe('empty');
    expect(one('gone')).toMatchObject({ mode: 'unknown', deviceIds: [] });
  });
  it('de-duplicates devices across selections', () => {
    expect(resolvedDeviceIds(resolveSources(['a', 'm1'], h))).toEqual(['d1', 'd2']);
  });
  it('singular wording', () => {
    expect(describeSource({ mode: 'sum', meterCount: 1 })).toBe('sum of 1 meter');
  });
});

describe('non-metered kinds', () => {
  // site-level shape: a (area) -> tx (transformer, as stored by a hierarchy that allows it) -> txm (meter).
  const node = (
    id: string,
    parentId: string,
    kind: string,
    deviceId: string | null,
    path: string,
  ) => ({
    id,
    parentId,
    kind,
    name: id.toUpperCase(),
    deviceId,
    isTotal: false,
    sortOrder: 99,
    path,
    depth: 2,
  });
  const withTx = {
    ...h,
    nodes: [
      ...h.nodes,
      node('tx', 'a', 'transformer', null, '/s/a/tx/'),
      node('txm', 'tx', 'meter', 'd-tx', '/s/a/tx/txm/'),
    ],
  } as typeof h;
  it('looks through a transformer: a meter under it counts once for its metered ancestor', () => {
    const ids = resolveSources(['a'], withTx)[0]!.deviceIds;
    expect([...ids].sort()).toEqual(['d-tx', 'd1', 'd2']);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('selecting a transformer resolves to its metered descendants', () => {
    expect(resolveSources(['tx'], withTx)[0]).toMatchObject({ mode: 'sum', deviceIds: ['d-tx'] });
  });
  it('selecting a supply looks through its transformer: the incomer total wins', () => {
    const supply = {
      ...h,
      nodes: [
        ...h.nodes,
        node('sup', 's', 'supply', null, '/s/sup/'),
        node('tx2', 'sup', 'transformer', null, '/s/sup/tx2/'),
        { ...node('inc', 'tx2', 'meter', 'd-inc', '/s/sup/tx2/inc/'), isTotal: true },
        node('ret', 'tx2', 'meter', 'd3', '/s/sup/tx2/ret/'),
        node('feed', 'tx2', 'feeder', null, '/s/sup/tx2/feed/'),
        node('fm', 'feed', 'meter', 'd-fm', '/s/sup/tx2/feed/fm/'),
      ],
    } as typeof h;
    expect(resolveSources(['sup'], supply)[0]).toMatchObject({
      mode: 'total',
      deviceIds: ['d-inc'],
    });
    expect(resolveSources(['tx2'], supply)[0]).toMatchObject({
      mode: 'total',
      deviceIds: ['d-inc'],
    });
  });
  it('supply without a total sums the nearest metered nodes once each and skips retired meters', () => {
    const supply = {
      ...h,
      nodes: [
        ...h.nodes,
        node('sup', 's', 'supply', null, '/s/sup/'),
        node('tx2', 'sup', 'transformer', null, '/s/sup/tx2/'),
        node('ret', 'tx2', 'meter', 'd3', '/s/sup/tx2/ret/'),
        node('feed', 'tx2', 'feeder', null, '/s/sup/tx2/feed/'),
        node('fm', 'feed', 'meter', 'd-fm', '/s/sup/tx2/feed/fm/'),
        node('fm2', 'feed', 'meter', 'd-fm', '/s/sup/tx2/feed/fm2/'),
      ],
    } as typeof h;
    const r = resolveSources(['sup'], supply)[0]!;
    expect(r.mode).toBe('sum');
    expect(r.deviceIds).toEqual(['d-fm']);
    expect(r.retiredDeviceIds).toEqual([]);
  });
  it('a supply with nothing metered below it is empty', () => {
    const lone = {
      ...h,
      nodes: [...h.nodes, node('sup', 's', 'supply', null, '/s/sup/')],
    } as typeof h;
    expect(resolveSources(['sup'], lone)[0]).toMatchObject({ mode: 'empty', deviceIds: [] });
  });
  it('ancestor wins: a node and a meter below the transformer are never summed together', () => {
    expect(pruneNested(['a', 'txm'], withTx)).toEqual(['a']);
  });
});

describe('a supply with more than one transformer', () => {
  type K = 'supply' | 'transformer' | 'meter' | 'area';
  const mk = (
    id: string,
    parentId: string,
    kind: K,
    deviceId: string | null = null,
    isTotal = false,
  ) => ({
    id,
    parentId,
    kind,
    name: id.toUpperCase(),
    deviceId,
    isTotal,
    sortOrder: 0,
    path: `/${id}/`,
    depth: 1,
  });
  const base = [
    { ...mk('s', 'x', 'area'), parentId: null, kind: 'site' },
    mk('sup', 's', 'supply'),
    mk('tx1', 'sup', 'transformer'),
    mk('i1', 'tx1', 'meter', 'd-i1', true),
    mk('A', 'tx1', 'area'),
    mk('a', 'A', 'meter', 'd-a'),
    mk('tx2', 'sup', 'transformer'),
    mk('i2', 'tx2', 'meter', 'd-i2', true),
    mk('B', 'tx2', 'area'),
    mk('b', 'B', 'meter', 'd-b'),
  ];
  const h2 = (extra: ReturnType<typeof mk>[] = [], retired: string[] = []) =>
    ({
      siteId: 's',
      revision: 1,
      nodes: [...base, ...extra],
      unassigned: [],
      retired: retired.map((d) => ({ id: d, name: d, enabled: false, nodeId: d })),
    }) as unknown as HierarchyResponse;

  it('supply and site are the sum of both incomers (no under-count)', () => {
    const h = h2();
    expect(resolveSources(['sup'], h)[0]).toMatchObject({
      mode: 'sum',
      deviceIds: ['d-i1', 'd-i2'],
      meterCount: 2,
    });
    expect(resolveSources(['s'], h)[0]).toMatchObject({
      mode: 'sum',
      deviceIds: ['d-i1', 'd-i2'],
    });
    expect(resolveSources(['tx2'], h)[0]).toMatchObject({ mode: 'total', deviceIds: ['d-i2'] });
  });
  it('a transformer without an incomer adds its own meters', () => {
    const h = h2([mk('tx3', 'sup', 'transformer'), mk('x', 'tx3', 'meter', 'd-x')]);
    expect(resolveSources(['sup'], h)[0]!.deviceIds).toEqual(['d-i1', 'd-i2', 'd-x']);
  });
  it('one transformer plus a direct incomer on the supply: the incomer is the supply', () => {
    const h = h2([mk('direct', 'sup', 'meter', 'd-direct', true)]);
    expect(resolveSources(['sup'], h)[0]).toMatchObject({ mode: 'total', deviceIds: ['d-direct'] });
  });
  it('a single-transformer supply still reads as one total meter at site level', () => {
    const one = h2();
    const only = {
      ...one,
      nodes: one.nodes.filter((n) => !['tx2', 'i2', 'B', 'b'].includes(n.id)),
    };
    expect(resolveSources(['s'], only)[0]).toMatchObject({ mode: 'total', deviceIds: ['d-i1'] });
  });
  it('ancestor wins: a transformer incomer is never summed with the site or supply', () => {
    const h = h2();
    expect(pruneNested(['s', 'i1', 'tx2'], h)).toEqual(['s']);
    expect(pruneNested(['tx1', 'i1', 'b'], h)).toEqual(['tx1', 'b']);
    const all = resolvedDeviceIds(resolveSources(pruneNested(['sup', 'i1', 'a', 'tx2'], h), h));
    expect(all).toEqual(['d-i1', 'd-i2']);
  });
  it('a retired incomer is never counted: the transformer falls back to what is below it', () => {
    const h = h2([], ['d-i2']);
    expect(resolveSources(['sup'], h)[0]!.deviceIds).toEqual(['d-i1', 'd-b']);
  });
  it('only meters, areas and the site are balanceable', () => {
    expect(isBalanceable('site')).toBe(true);
    expect(isBalanceable('area')).toBe(true);
    expect(isBalanceable('supply')).toBe(false);
    expect(isBalanceable('transformer')).toBe(false);
    expect(isBalanceable('meter')).toBe(false);
  });
});
