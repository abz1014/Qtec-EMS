import { PgAlarmRepositories } from '../src/app-db/pg-alarm.repositories';
import { PgAppRepositories } from '../src/app-db/pg-app.repositories';
import { AppDbService } from '../src/app-db/app-db.service';
import { AppConfig } from '../src/config';
import { Fixture, createFixture } from './db-fixture';

/**
 * Rows with the same time are ordered by their numeric id (9 before 10), also across pages.
 * PostgreSQL only: SQL Server is frozen and keeps its old order.
 */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const AT = new Date('2026-12-01T08:00:00.000Z');

describe('equal times are ordered by id number (postgres)', () => {
  let fx: Fixture;
  let db: AppDbService;

  beforeAll(async () => {
    fx = await createFixture(adminDsn as string);
    db = new AppDbService({ databaseUrl: fx.dsn } as AppConfig);
  });

  afterAll(async () => {
    await db?.onModuleDestroy();
    await fx?.drop();
  });

  const newestFirst = (ids: string[]) => [...ids].sort((a, b) => Number(b) - Number(a));

  it('audit log: order and `beforeId` paging', async () => {
    const audit = new PgAppRepositories(db).audit;
    for (let i = 0; i < 12; i++) {
      await audit.record({
        action: 'same_time',
        actorId: null,
        actorName: 'ord',
        targetType: null,
        targetId: null,
        ip: null,
      });
    }
    await db.execute('UPDATE audit_event SET time = $1 WHERE action = $2', [AT, 'same_time']);
    const base = { actions: ['same_time'] };
    const all = (await audit.list({ ...base, limit: 100 })).map((r) => r.id);
    expect(all).toHaveLength(12);
    expect(typeof all[0]).toBe('string'); // the audit id stays text
    expect(all).toEqual(newestFirst(all));
    const paged: string[] = [];
    for (let i = 0; i < 6; i++) {
      const beforeId = paged[paged.length - 1];
      paged.push(...(await audit.list({ ...base, limit: 5, beforeId })).map((r) => r.id));
    }
    expect(paged).toEqual(all);
  });

  it('alarm transitions: order and cursor paging', async () => {
    const { instances } = new PgAlarmRepositories(db);
    const { alarm } = await instances.pickup({
      siteId: 's1',
      ruleId: '00000000-0000-4000-8000-000000000000',
      ruleRevision: 1,
      kind: 'threshold',
      level: 'hi',
      category: 'power_quality',
      deviceId: 'mtr-10',
      tagKey: 'v_an',
      priority: 'high',
      direction: 'high',
      unit: 'V',
      setpoint: 253,
      value: 260,
      at: AT,
    });
    for (let i = 0; i < 11; i++) {
      await instances.appendTransition({
        alarmId: alarm.id,
        siteId: 's1',
        kind: 'extreme',
        value: 100 + i,
        at: AT,
      });
    }
    const q = { siteId: 's1', alarmId: alarm.id };
    const all = (await instances.history({ ...q, limit: 100 })).items.map((t) => t.id);
    expect(all).toHaveLength(12);
    expect(all).toEqual(newestFirst(all));
    const paged: string[] = [];
    let after: { time: Date; id: string } | undefined;
    for (let i = 0; i < 6; i++) {
      const page = await instances.history({ ...q, limit: 5, ...(after ? { after } : {}) });
      paged.push(...page.items.map((t) => t.id));
      after = page.next ?? undefined;
      if (!after) break;
    }
    expect(paged).toEqual(all);
  });
});
