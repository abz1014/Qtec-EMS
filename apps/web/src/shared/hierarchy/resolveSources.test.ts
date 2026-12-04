import { describe, expect, it } from 'vitest';
import { describeSource, resolvedDeviceIds, resolveSources } from './resolveSources';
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
  // Defensive: even a (invalid) meter below a transformer must never be counted in its ancestor.
  const withTx = {
    ...h,
    nodes: [
      ...h.nodes,
      {
        id: 'tx',
        parentId: 'a',
        kind: 'transformer',
        name: 'TX',
        deviceId: null,
        isTotal: false,
        sortOrder: 99,
        path: '/s/a/tx/',
        depth: 2,
      },
      {
        id: 'txm',
        parentId: 'tx',
        kind: 'meter',
        name: 'TXM',
        deviceId: 'd-tx',
        isTotal: false,
        sortOrder: 0,
        path: '/s/a/tx/txm/',
        depth: 3,
      },
    ],
  } as typeof h;
  it('a supply or transformer never contributes a meter to its ancestor', () => {
    expect(resolveSources(['a'], withTx)[0]!.deviceIds).toEqual(['d1', 'd2']);
  });
  it('selecting a transformer itself reads nothing', () => {
    expect(resolveSources(['tx'], withTx)[0]).toMatchObject({ mode: 'empty', deviceIds: [] });
  });
});
