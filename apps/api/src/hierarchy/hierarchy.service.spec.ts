import { UnprocessableEntityException } from '@nestjs/common';
import type { HierarchyRepository } from '../app-db/app.repositories';
import { HierarchyService } from './hierarchy.service';

const base = [
  { id: 'site', parentId: null, kind: 'site', name: 'Site' },
  { id: 'inc', parentId: 'site', kind: 'meter', name: 'Incomer', deviceId: 'd1', isTotal: true },
];

describe('HierarchyService.save: supply, transformer, icon and ratings', () => {
  const saved: { nodes: unknown[]; doc: { nodes: Record<string, unknown>[] } }[] = [];
  const repo = {
    siteExists: async () => true,
    listSiteDevices: async () => [{ id: 'd1', name: 'D1', enabled: true }],
    replace: async (_s: string, _r: number, nodes: unknown[], doc: never) => {
      saved.push({ nodes, doc });
      return { kind: 'ok', revision: 1, changed: true };
    },
    getCurrent: async () => ({ revision: 1, nodes: [] }),
  } as unknown as HierarchyRepository;
  const audit = { record: async () => undefined } as never;
  const svc = new HierarchyService(repo, audit);
  const actor = { id: 'u', username: 'u' };

  it('accepts supply -> transformer with ratings and an icon and stores them in the revision doc', async () => {
    saved.length = 0;
    const body = {
      siteId: 's1',
      nodes: [
        ...base,
        { id: 'u', parentId: 'site', kind: 'supply', name: 'Utility', ratingKv: 11 },
        {
          id: 't',
          parentId: 'u',
          kind: 'transformer',
          name: 'TX',
          ratingKva: 1600,
          icon: 'generic',
        },
      ],
    };
    await svc.save(body, 0, actor);
    expect(saved).toHaveLength(1);
    const byId = (id: string) => saved[0]!.doc.nodes.find((n) => n.id === id)!;
    expect(byId('u')).toMatchObject({ kind: 'supply', ratingKv: 11 });
    expect(byId('t')).toMatchObject({ kind: 'transformer', ratingKva: 1600, icon: 'generic' });
    expect('icon' in byId('inc')).toBe(false); // absent stays absent: hashes of old documents are unchanged
  });

  it('rejects a rating on a meter with 422 rating_not_allowed', async () => {
    const body = {
      siteId: 's1',
      nodes: [base[0], { ...base[1], ratingKv: 11 }],
    };
    const err = await svc.save(body, 0, actor).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect(JSON.stringify((err as UnprocessableEntityException).getResponse())).toContain(
      'rating_not_allowed',
    );
  });
});
