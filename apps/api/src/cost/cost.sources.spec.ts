import type { HierarchyNode } from '@qtech-ems/contracts';
import { resolveCostDevices } from './cost.sources';

type N = Pick<HierarchyNode, 'id' | 'parentId' | 'kind' | 'deviceId' | 'isTotal'>;
const n = (
  id: string,
  parentId: string | null,
  kind: N['kind'],
  deviceId: string | null = null,
  isTotal = false,
): N => ({ id, parentId, kind, deviceId, isTotal }) as N;

const tree: N[] = [
  n('site', null, 'site'),
  n('main', 'site', 'meter', 'd-main', true),
  n('hall', 'site', 'area'),
  n('hall-tot', 'hall', 'meter', 'd-hall', true),
  n('m1', 'hall', 'meter', 'd-1'),
  n('m2', 'hall', 'meter', 'd-2'),
  n('old', 'site', 'meter', 'd-old'),
  n('tf', 'site', 'transformer'),
  n('tf-m', 'tf', 'meter', 'd-tf'),
];

describe('resolveCostDevices', () => {
  it('empty selection is the site total meter', () => {
    expect(resolveCostDevices(tree, [], []).deviceIds).toEqual(['d-main']);
  });
  it('without a total meter the site is the sum of its children, looking through transformers', () => {
    const t = tree.filter((x) => x.id !== 'main');
    expect(resolveCostDevices(t, [], []).deviceIds).toEqual(['d-hall', 'd-old', 'd-tf']);
  });
  it('an area with a total meter is that meter, not its children', () => {
    expect(resolveCostDevices(tree, [], ['hall']).deviceIds).toEqual(['d-hall']);
  });
  it('ancestor wins: ancestor and descendant are not added together', () => {
    const r = resolveCostDevices(tree, [], ['site', 'hall', 'm1']);
    expect(r.deviceIds).toEqual(['d-main']);
    expect(r.droppedIds).toEqual(['hall', 'm1']);
  });
  it('siblings are summed', () => {
    expect(resolveCostDevices(tree, [], ['m1', 'm2']).deviceIds).toEqual(['d-1', 'd-2']);
  });
  it('retired meters are never counted', () => {
    expect(resolveCostDevices(tree, [{ id: 'd-main' }], []).deviceIds).toEqual([
      'd-hall',
      'd-old',
      'd-tf',
    ]);
    expect(resolveCostDevices(tree, [{ id: 'd-1' }], ['m1', 'm2']).deviceIds).toEqual(['d-2']);
    expect(resolveCostDevices(tree, [{ id: 'd-hall' }], ['hall']).deviceIds).toEqual([
      'd-1',
      'd-2',
    ]);
  });
  it('a sole retired meter shows its own cost, with a warning', () => {
    const r = resolveCostDevices(tree, [{ id: 'd-1' }], ['m1']);
    expect(r.deviceIds).toEqual(['d-1']);
    expect(r.warnings).toEqual(['meter d-1 is retired; showing its own cost']);
  });
  it('a retired meter in a multi-select is excluded', () => {
    const r = resolveCostDevices(tree, [{ id: 'd-1' }], ['m1', 'm2']);
    expect(r.deviceIds).toEqual(['d-2']);
    expect(r.warnings).toEqual(['meter d-1 is retired and was not counted']);
    expect(resolveCostDevices(tree, [{ id: 'd-1' }], ['m1', 'old']).deviceIds).toEqual(['d-old']);
  });
  it('a retired Total picked with other nodes warns and adds nothing (C4)', () => {
    const r = resolveCostDevices(tree, [{ id: 'd-main' }], ['main', 'old']);
    expect(r.deviceIds).toEqual(['d-old']);
    expect(r.warnings).toEqual(['meter d-main is retired and was not counted']);
    // a live meter alone gets no such warning
    expect(resolveCostDevices(tree, [], ['m1', 'm2']).warnings).toEqual([]);
  });
  it('a retired meter dropped under a selected ancestor raises no warning', () => {
    const r = resolveCostDevices(tree, [{ id: 'd-1' }], ['hall', 'm1']);
    expect(r.warnings).toEqual([]);
  });
  it('a retired meter under a node is excluded', () => {
    const t = tree.filter((x) => x.id !== 'hall-tot');
    const r = resolveCostDevices(t, [{ id: 'd-1' }], ['hall']);
    expect(r.deviceIds).toEqual(['d-2']);
    expect(r.warnings).toEqual([]);
  });
  it('reports unknown ids', () => {
    expect(resolveCostDevices(tree, [], ['nope']).unknownIds).toEqual(['nope']);
  });
  it('retired total meter falls back to the children sum with a warning', () => {
    const r = resolveCostDevices(tree, [{ id: 'd-hall' }], ['hall']);
    expect(r.deviceIds).toEqual(['d-1', 'd-2']);
    expect(r.warnings).toEqual(['total meter d-hall is retired; using sum of children']);
  });
});

describe('resolveCostDevices: supply with more than one transformer', () => {
  const base: N[] = [
    n('site', null, 'site'),
    n('sup', 'site', 'supply'),
    n('tx1', 'sup', 'transformer'),
    n('i1', 'tx1', 'meter', 'd-i1', true),
    n('a', 'tx1', 'meter', 'd-a'),
    n('tx2', 'sup', 'transformer'),
    n('i2', 'tx2', 'meter', 'd-i2', true),
    n('b', 'tx2', 'meter', 'd-b'),
  ];
  it('two transformers give I1 + I2, not only the first incomer', () => {
    expect(resolveCostDevices(base, [], []).deviceIds).toEqual(['d-i1', 'd-i2']);
    expect(resolveCostDevices(base, [], ['sup']).deviceIds).toEqual(['d-i1', 'd-i2']);
  });
  it('the site Total wins over the incomers whatever the node order (no double count)', () => {
    const t = n('t', 'site', 'meter', 'd-t', true);
    expect(resolveCostDevices([...base, t], [], []).deviceIds).toEqual(['d-t']);
    expect(
      resolveCostDevices([base[0]!, base[1]!, base[2]!, base[3]!, t, ...base.slice(4)], [], [])
        .deviceIds,
    ).toEqual(['d-t']);
  });
  it('an area with its own Total and a transformer incomer reads as the Total', () => {
    const nodes = [
      n('site', null, 'site'),
      n('ar', 'site', 'area'),
      n('tx', 'ar', 'transformer'),
      n('i', 'tx', 'meter', 'd-i', true),
      n('t', 'ar', 'meter', 'd-t', true),
    ];
    expect(resolveCostDevices(nodes, [], ['ar']).deviceIds).toEqual(['d-t']);
  });
  it('a retired incomer falls back to the meters below it, with a warning', () => {
    const r = resolveCostDevices(base, [{ id: 'd-i2' }], []);
    expect(r.deviceIds).toEqual(['d-i1', 'd-b']);
    expect(r.warnings.join()).toContain('d-i2');
  });
  it('no warning when a live site Total sits above a retired incomer', () => {
    const t = n('t', 'site', 'meter', 'd-t', true);
    const r = resolveCostDevices([...base, t], [{ id: 'd-i2' }], []);
    expect(r.deviceIds).toEqual(['d-t']);
    expect(r.warnings).toEqual([]);
  });
  it('warns once per retired incomer that really fell back, and for a retired site Total', () => {
    const t = n('t', 'site', 'meter', 'd-t', true);
    const r = resolveCostDevices([...base, t], [{ id: 'd-t' }, { id: 'd-i1' }], []);
    expect(r.deviceIds).toEqual(['d-a', 'd-i2']);
    expect(r.warnings.filter((w) => w.includes('d-t'))).toHaveLength(1);
    expect(r.warnings.filter((w) => w.includes('d-i1'))).toHaveLength(1);
  });
});

describe('resolveCostDevices: a live Total beside the nodes it measures', () => {
  const nodes: N[] = [
    n('site', null, 'site'),
    n('inc', 'site', 'meter', 'd-inc', true),
    n('m1', 'site', 'meter', 'd-1'),
    n('m2', 'site', 'meter', 'd-2'),
    n('ar', 'site', 'area'),
    n('m3', 'ar', 'meter', 'd-3'),
  ];
  it('a Total plus a child keeps the Total and drops the child', () => {
    const r = resolveCostDevices(nodes, [], ['inc', 'm1']);
    expect(r.deviceIds).toEqual(['d-inc']);
    expect(r.droppedIds).toEqual(['m1']);
  });
  it('the order of the picks does not matter', () => {
    const r = resolveCostDevices(nodes, [], ['m1', 'inc']);
    expect(r.deviceIds).toEqual(['d-inc']);
    expect(r.droppedIds).toEqual(['m1']);
  });
  it('a Total plus two children drops both, including one deeper in the tree', () => {
    const r = resolveCostDevices(nodes, [], ['m1', 'inc', 'm3']);
    expect(r.deviceIds).toEqual(['d-inc']);
    expect(r.droppedIds).toEqual(['m1', 'm3']);
    expect(resolveCostDevices(nodes, [], ['inc', 'm1', 'm2']).droppedIds).toEqual(['m1', 'm2']);
  });
  // The winner is the first Total in the repository's order, which is (sort_order, id): the tree array here
  // is already in that order, so `inc` precedes `inc2` whichever way the picks are listed.
  it('two live Totals under one parent count once: the first in tree order wins', () => {
    const t = [...nodes, n('inc2', 'site', 'meter', 'd-inc2', true)];
    const r = resolveCostDevices(t, [], ['inc2', 'inc']);
    expect(r.deviceIds).toEqual(['d-inc']);
    expect(r.droppedIds).toEqual(['inc2']);
  });
  it('a retired Total covers nothing and adds nothing', () => {
    const r = resolveCostDevices(nodes, [{ id: 'd-inc' }], ['inc', 'm1']);
    expect(r.deviceIds).toEqual(['d-1']);
    expect(r.droppedIds).toEqual([]);
  });
  it('a Total under an area does not cover a meter outside that area', () => {
    const t: N[] = [
      n('site', null, 'site'),
      n('a', 'site', 'area'),
      n('a-tot', 'a', 'meter', 'd-atot', true),
      n('a1', 'a', 'meter', 'd-a1'),
      n('b', 'site', 'area'),
      n('b1', 'b', 'meter', 'd-b1'),
    ];
    const r = resolveCostDevices(t, [], ['a-tot', 'a1', 'b1']);
    expect(r.deviceIds).toEqual(['d-atot', 'd-b1']);
    expect(r.droppedIds).toEqual(['a1']);
  });
  it('a Total does not cover meters of another transformer', () => {
    const t: N[] = [
      n('site', null, 'site'),
      n('tx1', 'site', 'transformer'),
      n('i1', 'tx1', 'meter', 'd-i1', true),
      n('tx2', 'site', 'transformer'),
      n('b', 'tx2', 'meter', 'd-b'),
    ];
    expect(resolveCostDevices(t, [], ['i1', 'b']).deviceIds).toEqual(['d-i1', 'd-b']);
  });
  it('an empty selection and a sole retired pick keep their rules', () => {
    expect(resolveCostDevices(nodes, [], []).deviceIds).toEqual(['d-inc']);
    const r = resolveCostDevices(nodes, [{ id: 'd-1' }], ['m1']);
    expect(r.deviceIds).toEqual(['d-1']);
    expect(r.warnings).toEqual(['meter d-1 is retired; showing its own cost']);
  });
});
