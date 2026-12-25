import { NotImplementedException } from '@nestjs/common';
import { MssqlHierarchyRepository } from './mssql-app.repositories';

describe('MssqlHierarchyRepository retirement dates (C-4, OD-05)', () => {
  it('answers 501 with a plain message: SQL Server is frozen at version 15 and keeps no retirement dates', async () => {
    const repo = Object.create(MssqlHierarchyRepository.prototype) as MssqlHierarchyRepository;
    const err = await repo.setDeviceRetirement().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotImplementedException);
    expect((err as NotImplementedException).getStatus()).toBe(501);
    expect((err as Error).message).toMatch(/SQL Server/);
  });

  it('answers the same for the suggested date', async () => {
    const repo = Object.create(MssqlHierarchyRepository.prototype) as MssqlHierarchyRepository;
    await expect(repo.lastGoodReading()).rejects.toBeInstanceOf(NotImplementedException);
  });
});
