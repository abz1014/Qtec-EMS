import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { PgEnergyReviewRepository } from '../src/app-db/pg-energy-review.repositories';
import { EnergyGuardService } from '../src/energy-guard/energy-guard.service';
import { HELD_NOTE_FAILED } from '../src/energy-guard/held-report-note';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/** The same numbers on every run. */
let seed = 7;
const pick = (n: number) => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
/** Times on a grid of half minutes, so that edges of jumps, queued ranges and periods often meet. */
const T0 = Date.parse('2026-03-01T00:00:00Z');
const at = (step: number) => T0 + step * 30_000;
const iso = (t: number) => new Date(t).toISOString();

interface Jump {
  meter: string;
  tag: number;
  prev: number;
  cur: number;
  decision: 'accept' | 'meter_replaced';
  held: boolean;
}

/** The decisions a report counts as not yet in its totals: held row still there, or queued for the recount. */
describe('held readings waiting for the recount (C-1)', () => {
  let fixture: Fixture;
  let app: Awaited<ReturnType<typeof createApp>>;
  let db: Client;
  const meters = ['q1', 'q2', 'q3', 'q4'];
  const jumps: Jump[] = [];

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    await db.query(
      `SELECT alter_job(job_id, next_start => now() + interval '1 day')
         FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    for (const meter of meters) {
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
      const tag = rows[0]!.id;
      for (let i = 0; i < 40; i++) {
        const prev = i * 5 + pick(2);
        const j: Jump = {
          meter,
          tag,
          prev,
          // also the two readings at one time
          cur: prev + pick(7),
          decision: pick(8) === 0 ? 'meter_replaced' : 'accept',
          held: pick(6) === 0,
        };
        jumps.push(j);
        await db.query(
          `INSERT INTO energy_guard_review (tag_id, device_id, decision, prev_time, prev_value, cur_time,
             cur_value, jump_kwh, limit_kw, tolerance, reviewed_by, note)
           VALUES ($1, $2, $3, $4, 1, $5, 900000, 900, 5000, 1.5, 'x', 'x')`,
          [tag, meter, j.decision, iso(at(j.prev)), iso(at(j.cur))],
        );
        if (j.held) {
          await db.query(
            `INSERT INTO energy_held (tag_id, prev_time, cur_time, prev_value, cur_value, delta,
               span_minutes, status, jump_kwh, limit_kw, tolerance, limit_source)
             VALUES ($1, $2, $3, 1, 900000, 899999, 1, 0, 900, 5000, 1.5, 'default')`,
            [tag, iso(at(j.prev)), iso(at(j.cur))],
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
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await db?.end();
    await fixture?.drop();
  });

  interface Range {
    kind: string;
    tag: number;
    from: number;
    to: number;
  }

  it('counts the same as the rule, with and without a queue', async () => {
    const repo = app.get(PgEnergyReviewRepository);
    const minute = (t: number) => Math.floor(t / 60_000) * 60_000;
    const seen = new Set<number>();
    for (let round = 0; round < 12; round++) {
      await db.query('DELETE FROM ems_late_range');
      const queue: Range[] = [];
      // the first round has no queue; later ones several ranges per counter, some of the other kind
      for (let i = 0; i < round * 6; i++) {
        const from = pick(200);
        const r = {
          kind: pick(4) === 0 ? 'sample' : 'counter',
          tag: jumps[pick(jumps.length)]!.tag,
          from,
          to: from + pick(5),
        };
        queue.push(r);
        await db.query(
          'INSERT INTO ems_late_range (kind, tag_id, t_from, t_to) VALUES ($1, $2, $3, $4)',
          [r.kind, r.tag, iso(at(r.from)), iso(at(r.to))],
        );
      }
      const start = pick(120);
      const from = at(start);
      const to = at(start + 20 + pick(100));
      const ids = meters.slice(0, 1 + pick(meters.length));
      const expected = jumps.filter(
        (j) =>
          ids.includes(j.meter) &&
          j.decision !== 'meter_replaced' &&
          at(j.cur) > from &&
          minute(at(j.cur)) > from &&
          (at(j.prev) < to || minute(at(j.cur)) <= to) &&
          (j.held ||
            queue.some(
              (r) => r.kind === 'counter' && r.tag === j.tag && r.from <= j.cur && r.to >= j.prev,
            )),
      ).length;
      const got = await repo.heldInPeriod({
        deviceIds: ids,
        tagKeys: ['e_act_del'],
        from: new Date(from),
        to: new Date(to),
      });
      expect([round, got.waiting]).toEqual([round, expected]);
      seen.add(expected);
    }
    expect(seen.size).toBeGreaterThan(4);
  }, 60_000);

  it('answers for one meter while another has 43,000 decisions and 5,000 queued ranges', async () => {
    await db.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ('busy', 's1', 'busy', 'generic', 20, 'tcp1', true)`,
    );
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO tag (device_id, key, unit, is_counter, meta)
       VALUES ('busy', 'e_act_del', 'Wh', true, '{}') RETURNING id`,
    );
    const tag = rows[0]!.id;
    await db.query(
      `INSERT INTO energy_guard_review (tag_id, device_id, decision, prev_time, prev_value, cur_time,
         cur_value, jump_kwh, limit_kw, tolerance, reviewed_by, note)
       SELECT $1, 'busy', 'accept', t, g, t + interval '1 minute', g + 900000, 900, 5000, 1.5, 'x', 'x'
         FROM generate_series(0, 42999) g,
              LATERAL (SELECT $2::timestamptz + g * interval '1 minute' AS t) b`,
      [tag, iso(at(0))],
    );
    await db.query(
      `INSERT INTO ems_late_range (kind, tag_id, t_from, t_to)
       SELECT 'counter', $1, t, t + interval '1 minute'
         FROM generate_series(0, 4999) g,
              LATERAL (SELECT $2::timestamptz + g * interval '8 minutes' AS t) b`,
      [tag, iso(at(0))],
    );
    await db.query('ANALYZE');
    const lines = await app.get(EnergyGuardService).reportNotesInTime({
      deviceIds: ['q1'],
      tagKeys: ['e_act_del'],
      from: new Date(at(0)),
      to: new Date(at(400)),
    });
    expect(lines).not.toContain(HELD_NOTE_FAILED);
    // and the busy meter itself, over its month
    const busy = await app.get(EnergyGuardService).reportNotesInTime({
      deviceIds: ['busy'],
      tagKeys: ['e_act_del'],
      from: new Date(at(0)),
      to: new Date(at(90_000)),
    });
    expect(busy).not.toContain(HELD_NOTE_FAILED);
  }, 120_000);
});
