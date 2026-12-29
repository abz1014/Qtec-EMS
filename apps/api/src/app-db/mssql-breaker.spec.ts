import { UnprocessableEntityException } from '@nestjs/common';
import type { HierarchyNode } from '@qtech-ems/contracts';
import type { MssqlAppDb } from './mssql-app-db';
import { MssqlHierarchyRepository } from './mssql-app.repositories';

const site: HierarchyNode = {
  id: 'plant',
  parentId: null,
  kind: 'site',
  name: 'Plant',
  deviceId: null,
  isTotal: false,
  sortOrder: 0,
  path: '/plant/',
  depth: 0,
};

const save = (node: HierarchyNode) => {
  const transaction = jest.fn().mockResolvedValue({ kind: 'ok', revision: 1, changed: true });
  const repo = new MssqlHierarchyRepository({ transaction } as unknown as MssqlAppDb);
  return { transaction, done: repo.replace('s1', 0, [node], {}, 'x', 'u') };
};

describe('MssqlHierarchyRepository breaker names and windings (SQL Server has no columns for them)', () => {
  it.each([
    { breakerName: 'Q1' },
    { primaryWinding: 'delta' as const },
    { secondaryWinding: 'star' as const },
  ])('refuses %o with 422 and a plain sentence, before it writes anything', async (extra) => {
    const { transaction, done } = save({ ...site, ...extra });
    const err = await done.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect((err as UnprocessableEntityException).getStatus()).toBe(422);
    expect((err as Error).message).toBe(
      'Breaker names and transformer windings cannot be saved on SQL Server; use PostgreSQL.',
    );
    expect(transaction).not.toHaveBeenCalled();
  });

  it('saves a tree without them as before', async () => {
    const { transaction, done } = save(site);
    await expect(done).resolves.toMatchObject({ kind: 'ok', changed: true });
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});
