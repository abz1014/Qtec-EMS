import { Client } from 'pg';
import { DbService } from '../src/db/db.service';
import { PgHistoryRepository } from '../src/history/pg-history.repository';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/**
 * `demandMinutes` reads each meter as one packed value and builds the minutes in the API. It must give, to the last
 * bit, what the plain row per minute query below gives (T1.1: faster, no figure changes).
 */
const REFERENCE = `
  WITH f AS (
    SELECT * FROM unnest($1::integer[], $2::float8[], $5::timestamptz[]) AS f(tag_id, factor, upto)
  ), m AS (
    SELECT g.minute, f.tag_id, e.delta::float8 * f.factor / e.span_minutes AS kwh
      FROM f
      JOIN energy_1m e ON e.tag_id = f.tag_id
     CROSS JOIN LATERAL generate_series(e.bucket, e.bucket + (e.span_minutes - 1) * INTERVAL '1 minute', INTERVAL '1 minute') AS g(minute)
     WHERE e.status = 0 AND e.bucket >= $3::timestamptz AND e.bucket < $4::timestamptz
       AND g.minute < f.upto AND g.minute < $4::timestamptz
    UNION ALL
    SELECT g.minute, f.tag_id, 0
      FROM f
      JOIN energy_zero_stretch z
        ON z.tag_id = f.tag_id AND z.cur_time > $3::timestamptz AND z.bucket < $3::timestamptz
     CROSS JOIN LATERAL generate_series(
             z.bucket, z.bucket + (z.span_minutes - 1) * INTERVAL '1 minute', INTERVAL '1 minute') AS g(minute)
     WHERE g.minute >= $3::timestamptz AND g.minute < f.upto AND g.minute < $4::timestamptz
  )
  SELECT minute AS ts, sum(kwh ORDER BY tag_id)::float8 AS kwh, count(DISTINCT tag_id)::int AS n_ok
    FROM m
   GROUP BY minute
   ORDER BY minute`;

const MIN = 60_000;
const T0 = Date.parse('2026-03-01T00:00:00Z');
const MINUTES = 3 * 1440;

describe('the packed demand read equals the row by row read', () => {
  let fixture: Fixture;
  let client: Client;
  let db: DbService;
  let ids: number[];
  const FACTORS = [0.001, 1, 1000, 0.001];
  const RETIRED_AT = new Date(T0 + 1000 * MIN + 30_000);

  // a fixed seed: a failure can be repeated
  let seed = 20261225;
  const random = (n: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    client = new Client({ connectionString: fixture.dsn });
    await client.connect();
    await client.query(
      `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    ids = [];
    for (let n = 0; n < 4; n++) {
      await client.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ($1, 's1', $1, 'generic', $2, 'tcp1', $3)`,
        [`r${n}`, 80 + n, n !== 3],
      );
      const r = await client.query<{ id: number }>(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ($1, 'e_act_del', 'Wh', true) RETURNING id`,
        [`r${n}`],
      );
      ids.push(r.rows[0]!.id);
    }
    await client.query(
      `INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('r3', $1)`,
      [RETIRED_AT],
    );
    for (const id of ids) {
      const rows: { m: number; delta: number; span: number; status: number }[] = [];
      for (let m = 0; m < MINUTES;) {
        const what = random(100);
        let span = 1;
        let delta = random(100_000_000);
        let status = 0;
        if (what < 3)
          status = 1; // estimated
        else if (what < 4)
          status = 2; // reset
        else if (what < 5)
          status = 3; // rollover
        else if (what < 8) {
          m += 1 + random(40); // no reading
          continue;
        } else if (what < 10) {
          span = 2 + random(200); // the counter stood still
          delta = 0;
        } else if (what < 11) span = 2 + random(5); // one row over several minutes
        rows.push({ m, delta, span, status });
        m += span;
      }
      const at = (m: number) => new Date(T0 + m * MIN).toISOString();
      await client.query(
        `INSERT INTO energy_1m (bucket, tag_id, delta, span_minutes, status, prev_value, cur_value, prev_time, cur_time)
         SELECT x.b, $1, x.d, x.s, x.st, 0, coalesce(x.d, 0), x.b, x.b + x.s * INTERVAL '1 minute'
           FROM unnest($2::timestamptz[], $3::numeric[], $4::int[], $5::smallint[]) AS x(b, d, s, st)`,
        [
          id,
          rows.map((r) => at(r.m)),
          // a reset minute carries no energy
          rows.map((r) => (r.status === 2 ? null : r.delta)),
          rows.map((r) => r.span),
          rows.map((r) => r.status),
        ],
      );
      await client.query(
        `INSERT INTO energy_zero_stretch (tag_id, prev_time, cur_time, bucket, span_minutes)
         SELECT tag_id, prev_time, cur_time, bucket, span_minutes FROM energy_1m
          WHERE tag_id = $1 AND status = 0 AND span_minutes > 1 AND delta = 0`,
        [id],
      );
    }
    // the older half compressed, as on a running system
    await client.query(
      `SELECT compress_chunk(c, if_not_compressed => true)
         FROM show_chunks('energy_1m', older_than => TIMESTAMPTZ '2026-03-03') c`,
    );
    db = new DbService({ databaseUrl: fixture.dsn } as never);
  });

  afterAll(async () => {
    await db?.onModuleDestroy();
    await client?.end();
    await fixture?.drop();
  });

  it('gives the same minutes and the same sums for any window, also mid-minute and past a retirement', async () => {
    const repo = new PgHistoryRepository(db);
    let compared = 0;
    for (let n = 0; n < 40; n++) {
      const from = new Date(T0 + random(MINUTES - 100) * MIN + (n % 2 ? random(MIN) : 0));
      const to = new Date(from.getTime() + (1 + random(n < 5 ? MINUTES : 600)) * MIN);
      // any order of the tags, any number of them
      const picked = ids
        .map((id, i) => ({ id, factor: FACTORS[i]!, key: random(1000) }))
        .sort((a, b) => a.key - b.key)
        .slice(0, 1 + random(4));
      const upto = picked.map((p) =>
        p.id === ids[3] && RETIRED_AT < to ? RETIRED_AT.toISOString() : to.toISOString(),
      );
      const expected = await client.query<{ ts: Date; kwh: number; n_ok: number }>(REFERENCE, [
        picked.map((p) => p.id),
        picked.map((p) => p.factor),
        from.toISOString(),
        to.toISOString(),
        upto,
      ]);
      const got = await repo.demandMinutes(
        picked.map((p) => p.id),
        picked.map((p) => p.factor),
        from,
        to,
      );
      expect(got).toEqual(
        expected.rows.map((r) => ({ ms: r.ts.getTime(), kwh: r.kwh, n_ok: r.n_ok })),
      );
      compared += got.length;
    }
    expect(compared).toBeGreaterThan(5000);
  });
});
