import { describe, expect, it } from 'vitest';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import { describeSource, resolveSources } from './resolveSources';

/**
 * A0 (F-11, design R5-5 point 5): which meters the site tiles add up while a site incomer is being replaced. The
 * plant draws 120 kW, the two feeders see 96 of it. Today's behaviour is pinned, also where it is wrong.
 */
type Node = HierarchyResponse['nodes'][number];
const node = (id: string, parentId: string | null, kind: Node['kind'], isTotal = false) =>
  ({
    id,
    parentId,
    kind,
    name: id,
    deviceId: kind === 'meter' ? id : null,
    isTotal,
  }) as Node;

const beside = (...incomers: Node[]) => [
  node('root', null, 'site'),
  ...incomers,
  node('f1', 'root', 'meter'),
  node('f2', 'root', 'meter'),
];
const below = (...incomers: Node[]) => [
  node('root', null, 'site'),
  node('sup', 'root', 'supply'),
  node('tr', 'sup', 'transformer'),
  ...incomers,
  node('fa', 'tr', 'feeder'),
  node('f1', 'fa', 'meter', true),
  node('fb', 'tr', 'feeder'),
  node('f2', 'fb', 'meter', true),
];
const site = (nodes: Node[]) => {
  const res = {
    nodes,
    unassigned: [],
    retired: [{ id: 'main', name: 'main', enabled: false }],
  } as unknown as HierarchyResponse;
  const [s] = resolveSources(['root'], res);
  return [s!.deviceIds.join('+'), describeSource(s!)];
};

describe.each([
  ['feeders beside the incomer', beside, 'root'],
  ['feeders below, under a transformer', below, 'tr'],
] as const)('site tile while the incomer is replaced: %s', (_name, tree, parent) => {
  const incomer = (id: string, total: boolean) => node(id, parent, 'meter', total);

  it('old incomer out: the feeders stand in (96 kW shown for 120)', () => {
    expect(site(tree(incomer('main', true)))).toEqual(['f1+f2', 'sum of 2 meters']);
  });

  it('new incomer beside, not a Total: added to the feeders (216 kW shown for 120)', () => {
    const [ids, text] = site(tree(incomer('main', true), incomer('newm', false)));
    expect(ids!.split('+').sort()).toEqual(['f1', 'f2', 'newm']);
    expect(text).toBe('sum of 3 meters');
  });

  it('new incomer as the Total: only it (120 kW)', () => {
    expect(site(tree(incomer('newm', true)))).toEqual(['newm', 'total meter']);
  });
});
