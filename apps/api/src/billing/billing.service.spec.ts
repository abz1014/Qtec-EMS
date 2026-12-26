import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  UnsupportedBillingRepository,
  type BillingRepository,
} from '../app-db/billing.repositories';
import type { HierarchyRepository } from '../app-db/app.repositories';
import type { HistoryRepository } from '../history/history.repository';
import { BillingService } from './billing.service';
import { UnsupportedMeterReplacementRepository } from '../app-db/meter-replacement.repositories';

/** SQL Server (frozen, OD-09): every billing call is a clean 409, never a 500. */
describe('utility connections on SQL Server', () => {
  const service = new BillingService(
    new UnsupportedBillingRepository(),
    {
      listSites: async () => [{ id: 's1', timezone: 'Asia/Karachi' }],
    } as unknown as HierarchyRepository,
    {} as HistoryRepository,
    new UnsupportedMeterReplacementRepository(),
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
    name: id,
    isTotal: id === 'm-old' || id === 'm-new',
  });
  const nodes = [
    node('site', null, 'site'),
    node('sup', 'site', 'supply'),
    node('m-old', 'sup', 'meter', 'old'),
    node('m-new', 'sup', 'meter', 'new'),
    node('m-1', 'sup', 'meter', 'fd1'),
  ];
  const device = (id: string, retiredAt: string | null) => ({
    id,
    name: id,
    enabled: retiredAt === null,
    retired_at: retiredAt,
  });
  const service = new BillingService(
    {
      otherSiteDevices: async () => new Set<string>(),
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
    } as unknown as BillingRepository,
    {
      listSites: async () => [{ id: 's1', timezone: 'Asia/Karachi' }],
      getCurrent: async () => ({ nodes }),
    } as unknown as HierarchyRepository,
    {
      listDevices: async () => [
        device('old', '2026-11-01T00:00:00Z'),
        device('new', null),
        device('fd1', null),
      ],
    } as unknown as HistoryRepository,
    new UnsupportedMeterReplacementRepository(),
  );

  it.each([
    ['after the main meter was retired', '2026-12-24T07:00:00Z', ['new']],
    ['while it was in service', '2026-10-15T07:00:00Z', ['old']],
  ])('%s', async (_name, at, expected) => {
    const s = await service.get('s1', Date.parse(at));
    expect(s.connections[0]!.incomerDeviceIds).toEqual(expected);
    expect(s.incomers.map((i) => i.deviceId)).toEqual(['new', 'old']);
  });
});

describe('what the warnings and today are read from', () => {
  const service = (billDates: string[], isTotal = true, supplyType?: string) =>
    new BillingService(
      {
        otherSiteDevices: async () => new Set<string>(),
        list: async () => [
          {
            id: 'c1',
            name: 'Grid',
            billingDay: null,
            demandCombination: 'coincident',
            revision: 1,
            deviceIds: [],
            billDates,
            sanctionedLoads: [
              { id: 'a', startDate: null, kw: 100 },
              { id: 'b', startDate: '2027-01-01', kw: 200 },
            ],
          },
        ],
      } as unknown as BillingRepository,
      {
        listSites: async () => [{ id: 's1', timezone: 'Asia/Karachi' }],
        getCurrent: async () => ({
          nodes: [
            { id: 'site', parentId: null, kind: 'site', name: 'Site' },
            { id: 'sup', parentId: 'site', kind: 'supply', name: 'Feed', supplyType },
            { id: 'm', parentId: 'sup', kind: 'meter', name: 'm', deviceId: 'd', isTotal },
          ],
        }),
      } as unknown as HierarchyRepository,
      {
        listDevices: async () => [
          { id: 'd', name: 'd', enabled: supplyType === undefined, retired_at: null },
        ],
      } as unknown as HistoryRepository,
      new UnsupportedMeterReplacementRepository(),
    );
  const at = Date.parse('2026-06-15T07:00:00Z');

  it('takes "today" in the site time zone, not UTC', async () => {
    const s = await service([]).get('s1', Date.parse('2026-12-31T20:00:00Z'));
    expect(s.connections[0]!.sanctionedLoadKw).toBe(200);
  });

  it.each([
    ['2026-02-14', 0],
    ['2026-02-15', 1],
  ])('a bill from 5 January to %s: %i long-bill warnings', async (next, count) => {
    const s = await service(['2026-01-05', next]).get('s1', at);
    expect(s.warnings.filter((w) => w.includes('bill date is missing'))).toHaveLength(count);
  });

  it('warns of a saved short bill, not of a piece with a guessed end', async () => {
    const s = await service(['2026-06-05', '2026-06-15']).get('s1', at);
    expect(s.warnings.filter((w) => w.includes('days long'))).toEqual([
      '"Grid": the bill from 5 June 2026 to 14 June 2026 is 10 days long. Check whether a bill date is wrong.',
    ]);
  });

  it.each([
    ['utility', 1],
    ['generator', 0],
  ])('a disabled %s meter with no retirement date: %i warnings', async (supply, count) => {
    const s = await service([], true, supply).get('s1', at);
    expect(s.warnings.filter((w) => w.includes('no retirement date'))).toHaveLength(count);
  });

  it('names a place with meters but no Total meter', async () => {
    const s = await service([], false).get('s1', at);
    expect(s.warnings).toContain('"Feed" has meters but no Total meter, so no bill includes them.');
  });
});

/** What the database refuses after the service's own checks passed (a race, or a name only it finds equal). */
describe('a refusal of the database', () => {
  const service = (error: object) =>
    new BillingService(
      {
        change: async () => {
          throw Object.assign(new Error('refused'), error);
        },
      } as unknown as BillingRepository,
      {
        listSites: async () => [{ id: 's1', timezone: 'Asia/Karachi' }],
      } as unknown as HierarchyRepository,
      {} as HistoryRepository,
      new UnsupportedMeterReplacementRepository(),
    );

  it.each([
    [{ code: '23505', constraint: 'utility_connection_name_uq' }, ConflictException, 'this name'],
    [
      { code: '23514', constraint: 'utility_incomer_same_site' },
      BadRequestException,
      'another site',
    ],
  ])('%j is not a 500', async (error, type, text) => {
    const err = await service(error)
      .createConnection('s1', { name: 'Grid' }, 'a')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(type);
    expect((err as Error).message).toContain(text);
  });
});

/** Disabled with no retirement date, moved to another site, still in this site's tree, on no connection. */
describe('a moved meter with no retirement date', () => {
  const connection = {
    id: 'c1',
    name: 'Grid',
    billingDay: null,
    demandCombination: 'coincident',
    revision: 1,
    deviceIds: [],
    billDates: [],
    sanctionedLoads: [],
  };
  const elsewhere = async () => new Set(['d']);
  const service = new BillingService(
    {
      list: async () => [connection],
      otherSiteDevices: elsewhere,
      change: async (_site: string, fn: (tx: unknown) => unknown) =>
        fn({ list: async () => [connection], otherSiteDevices: elsewhere }),
    } as unknown as BillingRepository,
    {
      listSites: async () => [{ id: 's1', timezone: 'Asia/Karachi' }],
      getCurrent: async () => ({
        nodes: [
          { id: 'site', parentId: null, kind: 'site', name: 'Site' },
          { id: 'sup', parentId: 'site', kind: 'supply', name: 'Feed' },
          { id: 'm', parentId: 'sup', kind: 'meter', name: 'm', deviceId: 'd', isTotal: true },
        ],
      }),
    } as unknown as HierarchyRepository,
    {
      listDevices: async () => [{ id: 'd', name: 'Grid B', enabled: false, retired_at: null }],
    } as unknown as HistoryRepository,
    new UnsupportedMeterReplacementRepository(),
  );

  it('is reported as still in the hierarchy, not as missing a date', async () => {
    const { warnings } = await service.get('s1');
    expect(warnings).toEqual([
      "Grid B now belongs to another site but is still in this site's hierarchy. Remove it from the hierarchy.",
    ]);
  });

  it('is refused as moved, not for its missing date', async () => {
    const err = await service
      .setIncomers('s1', 'c1', { revision: 1, deviceIds: ['d'] }, 'a')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as Error).message).toBe(
      "Grid B now belongs to another site and cannot be assigned here. Remove it from this site's hierarchy.",
    );
  });
});
