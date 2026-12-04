import { Client } from 'pg';
import type { AlarmListPage } from '../src/app-db/alarm.repositories';
import { PgAlarmRepositories } from '../src/app-db/pg-alarm.repositories';
import { AppDbService } from '../src/app-db/app-db.service';
import { AppConfig } from '../src/config';
import { DbService } from '../src/db/db.service';
import { PgHistoryRepository } from '../src/history/pg-history.repository';
import { Fixture, createFixture } from './db-fixture';

/**
 * PostgreSQL-only checks of B1.6: `HistoryRepository.eventsSince` on seeded events (there is no MSSQL history
 * repository yet) and the alarm list p95 bench with 100k transitions (acceptance: p95 <= 300 ms).
 */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('HistoryRepository.eventsSince (postgres)', () => {
  let fx: Fixture;
  let db: DbService;
  let repo: PgHistoryRepository;

  beforeAll(async () => {
    fx = await createFixture(adminDsn as string);
    const c = new Client({ connectionString: fx.dsn });
    await c.connect();
    await c.query(
      `INSERT INTO event (id, time, device_id, kind, detail) VALUES
         ('${id(2)}', '2026-12-03T10:00:00.000001Z', 'mtr-10', 'comm_fail', '{}'),
         ('${id(1)}', '2026-12-03T10:00:00.000001Z', 'mtr-10', 'comm_fail', '{"n":1}'),
         ('${id(3)}', '2026-12-03T10:00:00.000002Z', 'mtr-10', 'comm_restored', '{}'),
         ('${id(4)}', '2026-12-03T10:00:01.500000Z', 'mtr-11', 'counter_reset', '{}'),
         ('${id(5)}', '2026-12-03T10:00:02.000000Z', NULL, 'collector_start', '{}'),
         ('${id(6)}', '2026-12-03T09:59:59.000000Z', 'mtr-10', 'comm_fail', '{}')`,
    );
    await c.end();
    db = new DbService({ databaseUrl: fx.dsn } as AppConfig);
    repo = new PgHistoryRepository(db);
  });

  afterAll(async () => {
    await db?.onModuleDestroy();
    await fx?.drop();
  });

  it('returns events after the position, oldest first, ties ordered by id', async () => {
    const all = await repo.eventsSince('2026-12-03T10:00:00.000000Z', id(0), []);
    expect(all.map((e) => e.id)).toEqual([id(1), id(2), id(3), id(4), id(5)]);
    expect(all[0]).toMatchObject({
      time: '2026-12-03T10:00:00.000001Z',
      device_id: 'mtr-10',
      kind: 'comm_fail',
      detail: { n: 1 },
    });
    expect(all[4]?.device_id).toBeNull();
  });

  it('is exact to the microsecond (no event skipped or repeated at the same instant)', async () => {
    const afterFirst = await repo.eventsSince('2026-12-03T10:00:00.000001Z', id(1), []);
    expect(afterFirst.map((e) => e.id)).toEqual([id(2), id(3), id(4), id(5)]);
    const afterBoth = await repo.eventsSince('2026-12-03T10:00:00.000001Z', id(2), []);
    expect(afterBoth.map((e) => e.id)).toEqual([id(3), id(4), id(5)]);
  });

  it('filters by kind, limits, and pages without gaps', async () => {
    const some = await repo.eventsSince('2026-12-03T10:00:00.000000Z', id(0), [
      'counter_reset',
      'collector_start',
    ]);
    expect(some.map((e) => e.id)).toEqual([id(4), id(5)]);

    const seen: string[] = [];
    let pos = { time: '2026-12-03T10:00:00.000000Z', id: id(0) };
    for (let i = 0; i < 10; i++) {
      const page = await repo.eventsSince(pos.time, pos.id, [], 2);
      if (page.length === 0) break;
      seen.push(...page.map((e) => e.id));
      const last = page[page.length - 1]!;
      pos = { time: last.time, id: last.id };
    }
    expect(seen).toEqual([id(1), id(2), id(3), id(4), id(5)]);
    expect(await repo.eventsSince(pos.time, pos.id, [])).toEqual([]);
  });
});

describe('alarm list keyset with microsecond timestamps (postgres)', () => {
  let fx: Fixture;
  let app: AppDbService;
  let repos: PgAlarmRepositories;
  const ids: string[] = [];

  beforeAll(async () => {
    fx = await createFixture(adminDsn as string);
    app = new AppDbService({ databaseUrl: fx.dsn } as AppConfig);
    repos = new PgAlarmRepositories(app);
    const c = new Client({ connectionString: fx.dsn });
    await c.connect();
    // legacy W5 rows can carry microseconds: seven rows inside one millisecond, three of them at exactly the same instant
    for (let k = 1; k <= 7; k++) {
      const r = await repos.instances.pickup({
        siteId: 's1',
        ruleId: null,
        ruleRevision: 1,
        kind: 'voltage_ln',
        level: '',
        category: 'power_quality',
        deviceId: `us-${k}`,
        tagKey: 'v_an',
        priority: 'high',
        direction: 'high',
        setpoint: 253,
        value: 260,
        at: new Date('2026-12-03T09:00:00.000Z'),
      });
      const micro = k <= 4 ? k : 4;
      await c.query(
        `UPDATE app.alarm SET last_pickup_at = $2::timestamptz, started_at = $2::timestamptz WHERE id = $1`,
        [r.alarm.id, `2026-12-03T09:00:00.123${String(micro).padStart(3, '0')}Z`],
      );
      ids.push(r.alarm.id);
    }
    await c.end();
  });

  afterAll(async () => {
    await app?.onModuleDestroy();
    await fx?.drop();
  });

  it('exposes the microsecond key and pages without skipping or repeating at any page size', async () => {
    const all = await repos.instances.list('s1', { view: 'all', limit: 100 });
    expect(all.items).toHaveLength(7);
    expect(all.items[0]?.lastPickupKey).toBe('2026-12-03T09:00:00.123004Z');
    expect(all.items[all.items.length - 1]?.lastPickupKey).toBe('2026-12-03T09:00:00.123001Z');
    for (const size of [1, 2, 3, 5]) {
      const seen: string[] = [];
      let after: AlarmListPage['next'] = null;
      for (let guard = 0; guard < 10; guard++) {
        const page: AlarmListPage = await repos.instances.list('s1', {
          view: 'all',
          limit: size,
          ...(after ? { after } : {}),
        });
        seen.push(...page.items.map((i) => i.id));
        after = page.next;
        if (!after) break;
      }
      expect(seen).toHaveLength(7);
      expect(new Set(seen).size).toBe(7);
      expect(seen).toEqual(all.items.map((i) => i.id));
    }
  });
});

describe('alarm list performance (postgres, 100k transitions)', () => {
  let fx: Fixture;
  let app: AppDbService;
  let repos: PgAlarmRepositories;

  beforeAll(async () => {
    fx = await createFixture(adminDsn as string);
    const c = new Client({ connectionString: fx.dsn });
    await c.connect();
    // 20k occurrences over 400 devices and 50 rules: the first 1000 are active, the rest cleared;
    // a third of the cleared ones are never acknowledged (rtn_unacked).
    await c.query(`
      INSERT INTO app.alarm (id, site_id, rule_id, rule_revision, kind, level, category, device_id, tag_key, priority,
                             state, started_at, cleared_at, last_value, threshold, unit, direction, extreme_value,
                             extreme_at, last_pickup_at, acknowledged_at, acknowledged_by, revision)
      SELECT gen_random_uuid(), 's1', ('00000000-0000-4000-8000-' || lpad((g % 50)::text, 12, '0'))::uuid, 1,
             'threshold', CASE WHEN g <= 1000 THEN 'hi' ELSE 'lo' END, 'power_quality',
             CASE WHEN g <= 1000 THEN 'bd-' || g ELSE 'bd-' || (g % 400) END, 'v_an',
             (ARRAY['high','medium','low','info'])[1 + g % 4],
             CASE WHEN g <= 1000 THEN 'active' ELSE 'cleared' END,
             now() - g * interval '2 minutes',
             CASE WHEN g <= 1000 THEN NULL ELSE now() - g * interval '2 minutes' + interval '1 minute' END,
             250, 253, 'V', 'high', 260, now() - g * interval '2 minutes', now() - g * interval '2 minutes',
             CASE WHEN g % 3 = 0 THEN NULL ELSE now() END, CASE WHEN g % 3 = 0 THEN NULL ELSE 'Op' END, 1
        FROM generate_series(1, 20000) g`);
    await c.query(`
      INSERT INTO app.alarm_transition (alarm_id, site_id, time, kind, value)
      SELECT a.id, 's1', a.started_at + k * interval '10 seconds', 'extreme', 250 + k
        FROM app.alarm a CROSS JOIN generate_series(0, 4) k`);
    await c.query('ANALYZE app.alarm; ANALYZE app.alarm_transition;');
    await c.end();
    app = new AppDbService({ databaseUrl: fx.dsn } as AppConfig);
    repos = new PgAlarmRepositories(app);
  }, 120000);

  afterAll(async () => {
    await app?.onModuleDestroy();
    await fx?.drop();
  });

  const p95 = async (fn: () => Promise<unknown>, n = 40): Promise<number> => {
    await fn(); // warm up the plan and the pool
    const ms: number[] = [];
    for (let i = 0; i < n; i++) {
      const t = process.hrtime.bigint();
      await fn();
      ms.push(Number(process.hrtime.bigint() - t) / 1e6);
    }
    ms.sort((a, b) => a - b);
    return ms[Math.ceil(0.95 * n) - 1] as number;
  };

  it('keeps list, counts and history p95 under 300 ms', async () => {
    const now = new Date();
    const mid = await repos.instances.list('s1', { view: 'all', limit: 50, now });
    expect(mid.items).toHaveLength(50);
    let cursor = mid.next as { lastPickupAt: Date; id: string };
    for (let i = 0; i < 100; i++) {
      cursor = (await repos.instances.list('s1', { view: 'all', limit: 100, now, after: cursor }))
        .next as typeof cursor;
    }
    const cases: Array<[string, () => Promise<unknown>]> = [
      ['list active (50)', () => repos.instances.list('s1', { view: 'active', limit: 50, now })],
      ['list unacked (50)', () => repos.instances.list('s1', { view: 'unacked', limit: 50, now })],
      ['list recent (50)', () => repos.instances.list('s1', { view: 'recent', limit: 50, now })],
      [
        'list all, deep keyset page (100)',
        () => repos.instances.list('s1', { view: 'all', limit: 100, now, after: cursor }),
      ],
      [
        'list all, filtered high + q (50)',
        () =>
          repos.instances.list('s1', {
            view: 'all',
            priority: ['high'],
            q: 'bd-12',
            limit: 50,
            now,
          }),
      ],
      ['counts', () => repos.instances.counts('s1', now)],
      ['history site (50)', () => repos.instances.history({ siteId: 's1', limit: 50 })],
      [
        'history one alarm (100)',
        async () =>
          repos.instances.history({ siteId: 's1', alarmId: mid.items[0]!.id, limit: 100 }),
      ],
    ];
    const lines: string[] = [];
    for (const [name, fn] of cases) {
      const v = await p95(fn);
      lines.push(`${name.padEnd(36)} p95 ${v.toFixed(1)} ms`);
      expect({ name, ok: v <= 300 }).toEqual({ name, ok: true });
    }
    console.log(`alarm list bench (20k alarms, 100k transitions)\n${lines.join('\n')}`);
  }, 120000);
});
