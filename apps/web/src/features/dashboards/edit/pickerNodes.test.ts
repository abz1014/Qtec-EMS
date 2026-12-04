import { describe, expect, it } from 'vitest';
import type { HierarchyNode, HierarchyResponse } from '@qtech-ems/contracts';
import { balanceablePickerTree, isBalanceType } from './pickerNodes';

const node = (id: string, parentId: string | null, kind: HierarchyNode['kind']): HierarchyNode => ({
  id,
  parentId,
  kind,
  name: id,
  deviceId: null,
  isTotal: false,
  sortOrder: 0,
  path: `/${id}/`,
  depth: 0,
});

const h = (nodes: HierarchyNode[]): HierarchyResponse => ({
  siteId: 's',
  revision: 1,
  nodes,
  unassigned: [],
  retired: [],
});

describe('balance picker tree', () => {
  it('hides supply and transformer nodes and lifts their children', () => {
    const tree = balanceablePickerTree(
      h([
        node('site', null, 'site'),
        node('sup', 'site', 'supply'),
        node('tx1', 'sup', 'transformer'),
        node('area', 'tx1', 'area'),
        node('direct', 'site', 'meter'),
      ]),
    );
    expect(tree.nodes.map((n) => n.id)).toEqual(['site', 'area', 'direct']);
    expect(tree.nodes.find((n) => n.id === 'area')!.parentId).toBe('site');
  });

  it('returns the same object when nothing is hidden', () => {
    const src = h([node('site', null, 'site'), node('a', 'site', 'area')]);
    expect(balanceablePickerTree(src)).toBe(src);
  });

  it('knows the balance types', () => {
    expect(isBalanceType('energy_balance')).toBe(true);
    expect(isBalanceType('balance_by_area')).toBe(true);
    expect(isBalanceType('kpi')).toBe(false);
  });
});
