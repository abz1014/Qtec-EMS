import { BadRequestException } from '@nestjs/common';
import type { HierarchyRepository } from '../app-db/app.repositories';
import { HierarchyService } from './hierarchy.service';

const base = [
  { id: 'site', parentId: null, kind: 'site', name: 'Site' },
  { id: 'inc', parentId: 'site', kind: 'meter', name: 'Incomer', deviceId: 'd1', isTotal: true },
];

describe('HierarchyService.save: diagram-only kinds', () => {
  const calls: string[] = [];
  const repo = {
    siteExists: async () => {
      calls.push('siteExists');
      return true;
    },
    listSiteDevices: async () => [{ id: 'd1', name: 'D1', enabled: true }],
  } as unknown as HierarchyRepository;
  const svc = new HierarchyService(repo, {} as never);

  it.each(['supply', 'transformer'])(
    'rejects a %s node with a 400 before touching the DB',
    async (kind) => {
      calls.length = 0;
      const body = {
        siteId: 's1',
        nodes: [...base, { id: 'x', parentId: 'site', kind, name: 'X' }],
      };
      const err = await svc.save(body, 0, { id: 'u', username: 'u' }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as BadRequestException).message).toMatch(
        new RegExp(`"${kind}" nodes are not supported`),
      );
      expect(calls).toEqual([]);
    },
  );
});
