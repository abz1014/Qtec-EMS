import { describe, expect, it } from 'vitest';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import { maxDemandScope } from '@/features/dashboards/gadgets/DemandMdi';
import { describeSource, resolveSources } from './resolveSources';

/**
 * A0 (F-11, design R5-5 point 5): which meters the site tiles add up while a site incomer is being replaced. The
 * plant draws 120 kW, the two feeders see 96 of it. The screens show the feeders' sum and say so (owner decision
 * 2026-12-26). A new meter beside the feeders that is not yet the Total cannot be told from a feeder.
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
    expect(site(tree(incomer('main', true)))).toEqual(['f1+f2', 'from feeders, incomer missing']);
  });

  it('new incomer beside, not a Total: added to the feeders (216 kW shown for 120)', () => {
    const [ids, text] = site(tree(incomer('main', true), incomer('newm', false)));
    expect(ids!.split('+').sort()).toEqual(['f1', 'f2', 'newm']);
    expect(text).toBe('from feeders, incomer missing');
  });

  it('new incomer as the Total: only it (120 kW)', () => {
    expect(site(tree(incomer('newm', true)))).toEqual(['newm', 'total meter']);
  });
});

describe('maximum demand while an incomer is missing', () => {
  const at = Date.parse('2026-11-10T02:00:00Z');
  const hour = 3_600_000;
  const groups = (retiredAt: string | null) =>
    resolveSources(['root'], {
      nodes: beside(node('main', 'root', 'meter', true)),
      unassigned: [],
      retired: [{ id: 'main', name: 'main', enabled: false, retiredAt }],
    } as unknown as HierarchyResponse);
  const scope = (retiredAt: string | null, from: number, to: number) => {
    const g = groups(retiredAt);
    return maxDemandScope(g, g[0]!.deviceIds, from, to);
  };

  it('no known date, or retired before the period: none, never the feeders', () => {
    expect(scope(null, at, at + hour)).toMatchObject({ ids: [], none: true });
    expect(scope(new Date(at).toISOString(), at, at + hour)).toMatchObject({ none: true });
  });

  it('retired inside the period: the incomer, up to the date', () => {
    const s = scope(new Date(at).toISOString(), at - hour, at + hour);
    expect(s).toMatchObject({ ids: ['main'], to: at, none: false });
    expect(s.note).toContain('no maximum demand');
  });

  it('retired after the period: the incomer, for the whole period', () => {
    expect(scope(new Date(at).toISOString(), at - 2 * hour, at - hour)).toEqual({
      ids: ['main'],
      to: at - hour,
      note: null,
      none: false,
    });
  });
});
