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
    expect(resolveCostDevices(tree, [{ id: 'd-1' }], ['m1']).deviceIds).toEqual([]);
    expect(resolveCostDevices(tree, [{ id: 'd-hall' }], ['hall']).deviceIds).toEqual([
      'd-1',
      'd-2',
    ]);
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
