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
    expect(r.warnings).toEqual([]);
    expect(resolveCostDevices(tree, [{ id: 'd-1' }], ['m1', 'old']).deviceIds).toEqual(['d-old']);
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
