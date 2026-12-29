import { createHash } from 'node:crypto';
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

describe('HierarchyService.onSaved', () => {
  const make = (changed: boolean) => {
    const repo = {
      siteExists: async () => true,
      listSiteDevices: async () => [{ id: 'd1', name: 'D1', enabled: true }],
      replace: async () => ({ kind: 'ok', revision: 7, changed }),
      getCurrent: async () => ({ revision: 7, nodes: [] }),
    } as unknown as HierarchyRepository;
    return new HierarchyService(repo, { record: async () => undefined } as never);
  };
  const actor = { id: 'u', username: 'u' };
  const doc = { siteId: 'site', nodes: base };

  it('tells every listener the site and revision after a changing save, and unsubscribes', async () => {
    const svc = make(true);
    const a = jest.fn();
    const b = jest.fn();
    svc.onSaved(a);
    const off = svc.onSaved(b);
    await svc.save(doc, 6, actor);
    expect(a).toHaveBeenCalledWith({ siteId: 'site', revision: 7 });
    expect(b).toHaveBeenCalledTimes(1);
    off();
    await svc.save(doc, 7, actor);
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledTimes(1);
  });
  it('is silent when nothing changed and survives a throwing listener', async () => {
    const same = make(false);
    const l = jest.fn();
    same.onSaved(l);
    await same.save(doc, 7, actor);
    expect(l).not.toHaveBeenCalled();
    const svc = make(true);
    svc.onSaved(() => {
      throw new Error('boom');
    });
    const ok = jest.fn();
    svc.onSaved(ok);
    await expect(svc.save(doc, 6, actor)).resolves.toBeDefined();
    expect(ok).toHaveBeenCalled();
  });
});

describe('HierarchyService.save: breaker names and windings in the revision doc', () => {
  const actor = { id: 'u', username: 'u' };
  const capture = async (nodes: unknown[]) => {
    let seen: { doc: { nodes: Record<string, unknown>[] }; sha256: string } | undefined;
    const repo = {
      siteExists: async () => true,
      listSiteDevices: async () => [{ id: 'd1', name: 'D1', enabled: true }],
      replace: async (_s: string, _r: number, _n: unknown, doc: never, sha256: string) => {
        seen = { doc, sha256 };
        return { kind: 'ok', revision: 1, changed: true };
      },
      getCurrent: async () => ({ revision: 1, nodes: [] }),
    } as unknown as HierarchyRepository;
    await new HierarchyService(repo, { record: async () => undefined } as never).save(
      { siteId: 's1', nodes },
      0,
      actor,
    );
    return seen!;
  };
  /** The revision document of `base` as it was stored before the three fields existed. */
  const BEFORE =
    '{"siteId":"s1","nodes":[' +
    '{"id":"inc","parentId":"site","kind":"meter","name":"Incomer","deviceId":"d1","isTotal":true,"sortOrder":0},' +
    '{"id":"site","parentId":null,"kind":"site","name":"Site","deviceId":null,"isTotal":false,"sortOrder":0}]}';

  it('leaves the sha256 of a tree without them unchanged', async () => {
    const seen = await capture(base);
    expect(seen.sha256).toBe(createHash('sha256').update(BEFORE).digest('hex'));
    expect(JSON.stringify(seen.doc)).toBe(BEFORE);
  });

  it('carries each one only on the node that has it', async () => {
    const seen = await capture([
      ...base,
      { id: 'u', parentId: 'site', kind: 'supply', name: 'Utility' },
      {
        id: 't',
        parentId: 'u',
        kind: 'transformer',
        name: 'TX',
        breakerName: ' Q1 ',
        primaryWinding: 'delta',
        secondaryWinding: 'star',
      },
    ]);
    const node = (id: string) => seen.doc.nodes.find((n) => n.id === id)!;
    expect(node('t')).toMatchObject({
      breakerName: 'Q1',
      primaryWinding: 'delta',
      secondaryWinding: 'star',
    });
    for (const key of ['breakerName', 'primaryWinding', 'secondaryWinding'])
      expect(key in node('u')).toBe(false);
  });
});
