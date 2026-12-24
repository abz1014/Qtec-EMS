import { ConflictException } from '@nestjs/common';
import {
  UnsupportedBillingRepository,
  type BillingRepository,
} from '../app-db/billing.repositories';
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

describe('the meters of the running bill', () => {
  const node = (
    id: string,
    parentId: string | null,
    kind: string,
    deviceId: string | null = null,
  ) => ({
    id,
    parentId,
    kind,
    deviceId,
    isTotal: id === 'm-old',
  });
  const nodes = [
    node('site', null, 'site'),
    node('sup', 'site', 'supply'),
    node('m-old', 'sup', 'meter', 'old'),
    node('m-1', 'sup', 'meter', 'fd1'),
    node('m-2', 'sup', 'meter', 'fd2'),
  ];
  const device = (id: string, retiredAt: string | null) => ({
    id,
    name: id,
    enabled: retiredAt === null,
    retired_at: retiredAt,
  });
  const service = new BillingService(
    {
      list: async () => [
        {
          id: 'c1',
          name: 'Utility connection',
          billingDay: null,
          demandCombination: 'coincident',
          revision: 1,
          deviceIds: [],
          billDates: [],
          sanctionedLoads: [],
        },
      ],
      supplyTypes: async () => new Map(),
    } as unknown as BillingRepository,
    {
      listSites: async () => [{ id: 's1', timezone: 'Asia/Karachi' }],
      getCurrent: async () => ({ nodes }),
    } as unknown as HierarchyRepository,
    {
      listDevices: async () => [
        device('old', '2026-11-01T00:00:00Z'),
        device('fd1', null),
        device('fd2', null),
      ],
    } as unknown as HistoryRepository,
  );

  it.each([
    ['after the main meter was retired', '2026-12-24T07:00:00Z', ['fd1', 'fd2']],
    ['while it was in service', '2026-10-15T07:00:00Z', ['old']],
  ])('%s', async (_name, at, expected) => {
    const s = await service.get('s1', Date.parse(at));
    expect(s.connections[0]!.incomerDeviceIds).toEqual(expected);
    expect(s.incomers.map((i) => i.deviceId)).toEqual(['fd1', 'fd2', 'old']);
  });
});
