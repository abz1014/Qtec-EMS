import { placeSegments } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { AppDbService } from '../src/app-db/app-db.service';
import { UnsupportedMeterReplacementRepository } from '../src/app-db/meter-replacement.repositories';
import { PgMeterReplacementRepository } from '../src/app-db/pg-meter-replacement.repositories';
import { AppConfig } from '../src/config';
import { Fixture, createFixture } from './db-fixture';

/** Read-only repository of the replaced-meter links (F-11, R5-1). */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

describe('meter replacement repository', () => {
  let fixture: Fixture;
  let db: AppDbService;
  let repo: PgMeterReplacementRepository;

  const sql = async (text: string) => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(text);
    } finally {
      await c.end();
    }
  };

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    db = new AppDbService({ databaseUrl: fixture.dsn } as AppConfig);
    repo = new PgMeterReplacementRepository(db);
  });
  afterAll(async () => {
    await db?.onModuleDestroy();
    await fixture?.drop();
  });

  it('gives no link for a site that has none', async () => {
    expect(await repo.list('s1')).toEqual([]);
  });

  it('gives every link of the site, undone ones too, oldest end first, and no other site', async () => {
    await sql(`INSERT INTO site (id, name) VALUES ('s2', 'Other site');
      INSERT INTO device (id, site_id, name, template, unit_id, connection)
        VALUES ('far-a', 's2', 'a', 'generic', 1, 'tcp1'), ('far-b', 's2', 'b', 'generic', 2, 'tcp1');
      INSERT INTO app.meter_replacement
        (id, site_id, node_id, old_device_id, new_device_id, old_end_at, new_start_at, old_final_kwh, new_serial,
         created_by, undone_at, undone_by, old_retired_at_before, old_retired_by_before, new_node_before,
         bill_connection_before, place_device_before, new_bill_connection_before,
         old_retired_set_at_before)
      VALUES
        ('00000000-0000-4000-8000-000000000001', 's1', 'n1', 'mtr-10', 'empty-1',
         '2027-03-12T10:30Z', '2027-03-12T10:50Z', 5004, 'SN-1', 'u1', NULL, NULL,
         '2027-02-01T00:00Z', 'u3', '{"id": "n2"}', '00000000-0000-4000-8000-000000000009',
         'empty-1', '00000000-0000-4000-8000-000000000008', '2027-02-02T00:00Z'),
        ('00000000-0000-4000-8000-000000000002', 's1', 'n2', 'mtr-11', 'mtr-10',
         '2027-01-01T00:00Z', '2027-01-01T00:00Z', NULL, NULL, NULL, '2027-01-02T00:00Z', 'u2', NULL, NULL, NULL, NULL, NULL, NULL, NULL),
        ('00000000-0000-4000-8000-000000000003', 's2', 'n9', 'far-a', 'far-b',
         '2027-03-12T10:30Z', '2027-03-12T10:30Z', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)`);
    const links = await repo.list('s1');
    if (links === 'not_available') throw new Error('links expected');
    expect(links.map((l) => l.id.slice(-1))).toEqual(['2', '1']);
    expect(links[1]).toEqual({
      id: '00000000-0000-4000-8000-000000000001',
      siteId: 's1',
      nodeId: 'n1',
      oldDeviceId: 'mtr-10',
      newDeviceId: 'empty-1',
      oldEndAt: new Date('2027-03-12T10:30Z'),
      newStartAt: new Date('2027-03-12T10:50Z'),
      oldFinalKwh: 5004,
      newFirstKwh: null,
      oldCtRatio: null,
      oldPtRatio: null,
      newCtRatio: null,
      newPtRatio: null,
      newSerial: 'SN-1',
      note: null,
      createdBy: 'u1',
      createdAt: expect.any(Date),
      undoneBy: null,
      undoneAt: null,
      oldRetiredAtBefore: new Date('2027-02-01T00:00Z'),
      oldRetiredByBefore: 'u3',
      newNodeBefore: { id: 'n2' },
      billConnectionBefore: '00000000-0000-4000-8000-000000000009',
      placeDeviceBefore: 'empty-1',
      newBillConnectionBefore: '00000000-0000-4000-8000-000000000008',
      oldRetiredSetAtBefore: new Date('2027-02-02T00:00Z'),
    });
    // what the readers will do with it
    const parts = placeSegments(
      'empty-1',
      links,
      new Map([['empty-1', { enabled: true }]]),
      new Date('2027-03-12T10:00Z'),
      new Date('2027-03-12T11:00Z'),
    );
    expect(parts.map((p) => p.deviceId)).toEqual(['mtr-10', 'empty-1']);
  });

  it('says "not available" on SQL Server', async () => {
    expect(await new UnsupportedMeterReplacementRepository().list()).toBe('not_available');
  });

  it('says "not available" when the table is missing, and passes on any other error', async () => {
    await sql('ALTER TABLE app.meter_replacement RENAME TO meter_replacement_gone');
    // the missing table is asked about, never read, so the server logs no error
    const query = jest.spyOn(db, 'query');
    // as after a restart: a repository that saw the table does not ask again
    const older = new PgMeterReplacementRepository(db);
    expect(await older.list('s1')).toBe('not_available');
    expect(query.mock.calls.map(([text]) => text)).toEqual([
      expect.stringContaining('to_regclass'),
    ]);
    query.mockRestore();
    await sql('CREATE TABLE app.meter_replacement (site_id text)');
    await expect(older.list('s1')).rejects.toMatchObject({ code: '42703' });
  });
});
