import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import {
  HeldFilter,
  HeldRow,
  PgEnergyReviewRepository,
} from '../src/app-db/pg-energy-review.repositories';
import { EnergyGuardService } from '../src/energy-guard/energy-guard.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/** The same numbers on every run. */
let seed = 11;
const pick = (n: number) => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
const T0 = Date.parse('2026-03-01T00:00:00Z');
const at = (step: number) => new Date(T0 + step * 30_000).toISOString();

/**
 * The list of decisions picks its page first and works out "held again" for those rows only. Every row, the order,
 * the pages and the totals stay what one decision read by itself says.
 */
describe('the list of decisions (C-1)', () => {
  let fixture: Fixture;
  let app: Awaited<ReturnType<typeof createApp>>;
  let db: Client;
  const all: HeldRow[] = [];
  let repo: PgEnergyReviewRepository;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    await db.query(
      `SELECT alter_job(job_id, next_start => now() + interval '1 day')
         FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    await db.query(`INSERT INTO site (id, name) VALUES ('s2', 'Second') ON CONFLICT DO NOTHING`);
    const jump = [1, 5, 900_000];
    for (const [meter, site] of [
      ['r1', 's1'],
      ['r2', 's1'],
      ['r3', 's1'],
      ['r4', 's2'],
    ]) {
      await db.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ($1, $2, $1, 'generic', 20, 'tcp1', true)`,
        [meter, site],
      );
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO tag (device_id, key, unit, is_counter, meta)
         VALUES ($1, 'e_act_del', 'Wh', true, '{}') RETURNING id`,
        [meter],
      );
      const tag = rows[0]!.id;
      for (let i = 0; i < 40; i++) {
        const prev = i * 6 + pick(3);
        const cur = prev + 1 + pick(8);
        const decision = (['reject', 'accept', 'accept', 'meter_replaced'] as const)[pick(4)]!;
        const value = jump[pick(3)]!;
        // the time of the decision: few values, so that many tie
        await db.query(
          `INSERT INTO energy_guard_review (tag_id, device_id, decision, prev_time, prev_value, cur_time,
             cur_value, jump_kwh, limit_kw, tolerance, rejected_time, rejected_value, reviewed_by,
             reviewed_at, note)
           VALUES ($1, $2, $3, $4, 1, $5, $6, 900, 5000, 1.5, $7, $8, 'x', $9, 'x')`,
          [
            tag,
            meter,
            decision,
            at(prev),
            at(cur),
            value,
            decision === 'reject' ? at(prev) : null,
            decision === 'reject' ? 1 : null,
            at(1000 + pick(12)),
          ],
        );
        // held rows: the same jump, a longer one around it, one across its end, or none
        const kind = pick(5);
        if (kind < 3) {
          const [a, b] = [
            [prev, cur],
            [prev, cur + 2],
            [prev + 1, cur + 3],
          ][kind]!;
          await db.query(
            `INSERT INTO energy_held (tag_id, prev_time, cur_time, prev_value, cur_value, delta,
               span_minutes, status, jump_kwh, limit_kw, tolerance, limit_source)
             VALUES ($1, $2, $3, 1, $4, 1, 1, 0, 900, 5000, 1.5, 'default')
             ON CONFLICT DO NOTHING`,
            [tag, at(a!), at(b!), value],
          );
        }
        if (pick(6) === 0) {
          await db.query(
            `INSERT INTO ems_late_range (kind, tag_id, t_from, t_to) VALUES ('counter', $1, $2, $3)`,
            [tag, at(prev), at(cur)],
          );
        }
      }
    }
    app = await createApp(
      {
        databaseUrl: fixture.dsn,
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'on',
        liveUrl: undefined,
      },
      false,
    );
    await app.init();
    repo = app.get(PgEnergyReviewRepository);
    const ids = await db.query<{ id: string }>('SELECT id FROM energy_guard_review');
    for (const { id } of ids.rows) all.push((await repo.byReviewId(id))!);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await db?.end();
    await fixture?.drop();
  });

  it('has the cases that matter', () => {
    expect(all).toHaveLength(160);
    expect(all.filter((r) => r.held_again_id).length).toBeGreaterThan(5);
    expect(all.filter((r) => r.held_again_open).length).toBeGreaterThan(0);
    expect(all.filter((r) => r.recount_waiting).length).toBeGreaterThan(5);
    expect(all.filter((r) => !r.recount_waiting).length).toBeGreaterThan(5);
  });

  it('gives the same rows, order, pages and totals for every filter', async () => {
    let paged = 0;
    for (let round = 0; round < 60; round++) {
      const order = round % 2 ? 'cur_time' : 'reviewed_at';
      const [lo, span] = order === 'cur_time' ? [0, 250] : [1000, 12];
      const filter: HeldFilter = {};
      if (pick(3) === 0) filter.siteId = pick(3) === 0 ? 's2' : 's1';
      if (pick(4) === 0) filter.deviceId = `r${1 + pick(4)}`;
      if (pick(2) === 0) filter.from = new Date(at(lo + pick(span)));
      if (pick(2) === 0) filter.to = new Date(at(lo + pick(span)));
      const size = 1 + pick(30);
      const offset = pick(4) === 0 ? pick(200) : pick(3) * size;
      const time = (r: HeldRow) => (order === 'cur_time' ? r.cur_time : r.reviewed_at!).getTime();
      const expected = all
        .filter(
          (r) =>
            (!filter.siteId || r.site_id === filter.siteId) &&
            (!filter.deviceId || r.device_id === filter.deviceId) &&
            (!filter.from || time(r) >= filter.from.getTime()) &&
            (!filter.to || time(r) < filter.to.getTime()),
        )
        .sort(
          (a, b) =>
            time(b) - time(a) ||
            a.tag_id - b.tag_id ||
            Number(b.prev_us) - Number(a.prev_us) ||
            Number(b.review_id) - Number(a.review_id),
        );
      const got = await repo.list('reviewed', order, filter, size, offset);
      expect([round, got.total]).toEqual([round, expected.length]);
      expect(got.rows).toEqual(expected.slice(offset, offset + size));
      if (got.rows.length && offset) paged++;
    }
    expect(paged).toBeGreaterThan(5);
  }, 60_000);

  /** A meter of its own for the two tests below, so that the random rows above are not touched. */
  async function counter(meter: string): Promise<number> {
    await db.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ($1, 's1', $1, 'generic', 20, 'tcp1', true)`,
      [meter],
    );
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO tag (device_id, key, unit, is_counter, meta)
       VALUES ($1, 'e_act_del', 'Wh', true, '{}') RETURNING id`,
      [meter],
    );
    return rows[0]!.id;
  }

  it('puts the newer of two decisions with the same time, counter and earlier reading first', async () => {
    const tag = await counter('twin');
    const ids: string[] = [];
    for (const curValue of [700, 800]) {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO energy_guard_review (tag_id, device_id, decision, prev_time, prev_value, cur_time,
           cur_value, jump_kwh, limit_kw, tolerance, reviewed_by, reviewed_at, note)
         VALUES ($1, 'twin', 'accept', $2, 1, $3, $4, 900, 5000, 1.5, 'x', $5, 'x') RETURNING id`,
        [tag, at(0), at(2), curValue, at(1000)],
      );
      ids.push(rows[0]!.id);
    }
    const page = async (offset: number) =>
      (await repo.list('reviewed', 'reviewed_at', { deviceId: 'twin' }, 1, offset)).rows[0]!
        .review_id;
    expect([await page(0), await page(1)]).toEqual([ids[1], ids[0]]);
  });

  it('lists 200 decisions, oldest first, of a counter with 43,200 held readings within the limit', async () => {
    const tag = await counter('busy');
    await db.query(
      `INSERT INTO energy_held (tag_id, prev_time, cur_time, prev_value, cur_value, delta, span_minutes,
         status, jump_kwh, limit_kw, tolerance, limit_source)
       SELECT $1, t, t + interval '1 minute', g, g + 900000, 900000, 1, 0, 900, 5000, 1.5, 'default'
         FROM generate_series(0, 43199) g,
              LATERAL (SELECT timestamptz '2026-03-01' + g * interval '1 minute' AS t) b`,
      [tag],
    );
    await db.query(
      `INSERT INTO energy_guard_review (tag_id, device_id, decision, prev_time, prev_value, cur_time,
         cur_value, jump_kwh, limit_kw, tolerance, reviewed_by, reviewed_at, note)
       SELECT tag_id, 'busy', 'accept', prev_time, prev_value, cur_time, cur_value, jump_kwh, limit_kw,
              tolerance, 'x', timestamptz '2026-04-01' + prev_value * interval '1 second', 'x'
         FROM energy_held WHERE tag_id = $1 ORDER BY prev_time LIMIT 200`,
      [tag],
    );
    await db.query('ANALYZE');
    // out of time, this is refused with "Could not check for held energy readings."
    const got = await app
      .get(EnergyGuardService)
      .listInTime('reviewed', 'reviewed_at', { deviceId: 'busy' }, 1, 200);
    expect(got.total).toBe(200);
    expect(got.items).toHaveLength(200);
  }, 120_000);
});
