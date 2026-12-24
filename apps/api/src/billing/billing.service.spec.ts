import { ConflictException } from '@nestjs/common';
import { UnsupportedBillingRepository } from '../app-db/billing.repositories';
import type { HierarchyRepository } from '../app-db/app.repositories';
import type { HistoryRepository } from '../history/history.repository';
import { BillingService } from './billing.service';

/** SQL Server (frozen, OD-09): every billing call is a clean 409, never a 500. */
describe('utility connections on SQL Server', () => {
  const service = new BillingService(
    new UnsupportedBillingRepository(),
    {
      listSites: async () => [{ id: 's1', timezone: 'Asia/Karachi' }],
    } as unknown as HierarchyRepository,
    {} as HistoryRepository,
  );

  it.each([
    ['read', () => service.get('s1')],
    ['add a connection', () => service.createConnection('s1', { name: 'Grid' }, 'a')],
    ['enter a bill date', () => service.addDate('s1', 'c1', { date: '2026-12-05' }, 'e')],
  ])('%s answers 409', async (_name, run) => {
    const err = await run().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).message).toContain('not available on SQL Server');
  });
});
