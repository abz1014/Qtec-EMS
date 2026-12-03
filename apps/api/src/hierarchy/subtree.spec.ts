import { HierarchyNode } from '@qtech-ems/contracts';
import { HierarchyRepository } from '../app-db/app.repositories';
import { HierarchyService } from './hierarchy.service';

const n = (id: string, parentId: string | null, deviceId: string | null, path: string) =>
  ({
    id,
    parentId,
    kind: deviceId ? 'meter' : 'area',
    name: id,
    deviceId,
    isTotal: false,
    sortOrder: 0,
    path,
    depth: 0,
  }) as HierarchyNode;

const tree = [
  n('plant', null, null, '/plant/'),
  n('a', 'plant', null, '/plant/a/'),
  n('m1', 'a', 'd1', '/plant/a/m1/'),
  n('m2', 'a', 'd2', '/plant/a/m2/'),
  n('ab', 'plant', null, '/plant/ab/'),
  n('m3', 'ab', 'd3', '/plant/ab/m3/'),
];

const svc = () => {
  const repo = {
    siteExists: async (s: string) => s === 's1',
    listSiteIds: async () => ['s0', 's1'],
    listSites: async () => [{ id: 's1', name: 'One', timezone: 'Asia/Karachi' }],
    getCurrent: async (s: string) => ({ revision: 1, nodes: s === 's1' ? tree : [] }),
  } as unknown as HierarchyRepository;
  return new HierarchyService(repo, {} as never);
};

describe('HierarchyService.subtreeDevices / listSites', () => {
  it('collects devices below a node without matching sibling path prefixes', async () => {
    expect(await svc().subtreeDevices('a', undefined)).toEqual({
      siteId: 's1',
      deviceIds: ['d1', 'd2'],
    });
    expect((await svc().subtreeDevices('m3', 's1')).deviceIds).toEqual(['d3']);
    expect((await svc().subtreeDevices('plant', 's1')).deviceIds).toEqual(['d1', 'd2', 'd3']);
  });

  it('404 for an unknown node, 400 for a malformed id', async () => {
    await expect(svc().subtreeDevices('zz', 's1')).rejects.toMatchObject({ status: 404 });
    await expect(svc().subtreeDevices('a b', 's1')).rejects.toMatchObject({ status: 400 });
  });

  it('lists sites', async () => {
    expect(await svc().listSites()).toEqual([{ id: 's1', name: 'One', timezone: 'Asia/Karachi' }]);
  });
});
