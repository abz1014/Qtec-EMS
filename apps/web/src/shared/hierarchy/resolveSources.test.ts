import { describe, expect, it } from 'vitest';
import {
  coveringTotalId,
  describeSource,
  pruneNested,
  resolvedDeviceIds,
  resolveSources,
  selectionOverlaps,
} from './resolveSources';
import { indexHierarchy } from './model';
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
    // d3 is retired: history only, never part of a sum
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
  it('a retired meter is never in a total, but can still be read on its own', () => {
    expect(one('a').retiredDeviceIds).toEqual([]);
    expect(resolveSources(['retired:m3'], h)[0]).toMatchObject({
      mode: 'device',
      deviceIds: ['d3'],
      retiredDeviceIds: ['d3'],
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
  it('a total meter covers its siblings: main + an area is never counted twice', () => {
    expect(pruneNested(['a', 'main'], h)).toEqual(['main']);
    expect(pruneNested(['m1', 'main', 'b'], h)).toEqual(['main']);
    expect(selectionOverlaps(['a', 'main'], h)).toBe(true);
    expect(selectionOverlaps(['a', 'b'], h)).toBe(false);
    const idx = indexHierarchy(h);
    expect(coveringTotalId(idx, 'a')).toBe('main');
    expect(coveringTotalId(idx, 'm1')).toBe('main');
    // the total itself, the site and a node whose own total is an ancestor are not covered by it
    expect(coveringTotalId(idx, 'main')).toBeNull();
    expect(coveringTotalId(idx, 's')).toBeNull();
  });
});
