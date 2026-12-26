import { Client, QueryResultRow } from 'pg';
import { AppConfig } from '../src/config';
import { DbService } from '../src/db/db.service';
import { PgHistoryRepository } from '../src/history/pg-history.repository';
import { Fixture, createFixture } from './db-fixture';

/**
 * The event list sorts by the columns `time` and `id`, not by the text it returns for them.
 * Same rows, same order as sorting by the text, and the time index can serve it. PostgreSQL only.
 */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const TEXT = `SELECT id::text AS id,
                to_char(time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS time
           FROM event`;
type Row = { id: string; time: string };
const key = (r: Row) => `${r.time} ${r.id}`;

describe('event list order (postgres)', () => {
  let fx: Fixture;
  let db: DbService;
  let repo: PgHistoryRepository;
  const run: { sql: string; params: unknown[] }[] = [];

  beforeAll(async () => {
    fx = await createFixture(adminDsn as string);
    const c = new Client({ connectionString: fx.dsn });
    await c.connect();
    // 600 events with random ids: 40 per instant, instants in several chunks, some 1 microsecond apart.
    await c.query(
      `INSERT INTO event (id, time, device_id, kind, detail)
       SELECT gen_random_uuid(),
              timestamptz '2026-10-01T00:00:00Z' + (n % 5) * interval '9 days'
                + (n % 3) * interval '1 microsecond',
              'mtr-10', 'comm_fail', '{}'
         FROM generate_series(0, 599) n`,
    );
    await c.query('ANALYZE event');
    await c.end();
    db = new DbService({ databaseUrl: fx.dsn } as AppConfig);
    repo = new PgHistoryRepository({
      query: <T extends QueryResultRow>(sql: string, params: unknown[] = []) => {
        run.push({ sql, params });
        return db.query<T>(sql, params);
      },
    } as DbService);
  });

  afterAll(async () => {
    await db?.onModuleDestroy();
    await fx?.drop();
  });

  const textOrder = async (direction: 'ASC' | 'DESC') =>
    (await db.query<Row>(`${TEXT} ORDER BY 2 ${direction}, 1 ${direction}`)).map(key);

  it('lists newest first in pages, equal times included', async () => {
    const want = await textOrder('DESC');
    const got: string[] = [];
    let cursor: Row | undefined;
    for (let i = 0; i < 100; i++) {
      // limit + 1 rows come back: the extra one only says that a next page exists
      const page = (await repo.events({ limit: 17, ...(cursor ? { cursor } : {}) })).slice(0, 17);
      if (page.length === 0) break;
      got.push(...page.map(key));
      cursor = page[page.length - 1];
    }
    expect(got).toEqual(want);
  });

  it('replays oldest first in pages, equal times included', async () => {
    const want = await textOrder('ASC');
    const got: string[] = [];
    let after = { time: '2026-09-01T00:00:00.000000Z', id: '00000000-0000-0000-0000-000000000000' };
    for (let i = 0; i < 100; i++) {
      const page = await repo.eventsSince(after.time, after.id, [], 17);
      if (page.length === 0) break;
      got.push(...page.map(key));
      after = page[page.length - 1]!;
    }
    expect(got).toEqual(want);
  });

  it('can be served in time order, without sorting every matching event', async () => {
    run.length = 0;
    await repo.events({ limit: 20 });
    await repo.eventsSince(
      '2026-09-01T00:00:00.000000Z',
      '00000000-0000-0000-0000-000000000000',
      [],
    );
    expect(run).toHaveLength(2);
    const c = new Client({ connectionString: fx.dsn });
    await c.connect();
    try {
      // With these off the planner sorts the whole set only when no index can give the order.
      await c.query('SET enable_seqscan = off');
      await c.query('SET enable_sort = off');
      for (const { sql, params } of run) {
        const plan = await c.query<{ 'QUERY PLAN': string }>(
          `EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF) ${sql}`,
          params,
        );
        const text = plan.rows.map((r) => r['QUERY PLAN']).join('\n');
        expect(text).toMatch(/Index (Only )?Scan/);
        expect(text).not.toMatch(/(^\s*|->\s+)Sort( \(|$)/m);
      }
    } finally {
      await c.end();
    }
  });
});
