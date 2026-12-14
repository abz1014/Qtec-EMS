/**
 * Guard for the Demand / MDI per-bucket peak read (`StatsService.bucketMax`) on COMPRESSED chunks.
 *
 * Structural check: the SQL and parameters `windowMax` really sends are captured, `EXPLAIN (FORMAT JSON)` is run on
 * them, and the plan of 24 hourly windows of one day on several weeks of compressed 1-minute data may touch only the
 * one or two chunks of that day. A query that takes its time bounds only from the window list (no plan-time chunk
 * exclusion) plans every chunk and fails. A loose time budget is a secondary check, and the values are compared with
 * `StatsService.stats` on a sample of windows. Set DEMAND_PERF_DAYS (default 42) for a longer history, e.g. 365;
 * timings are printed. The scratch database gets its columnstore settings from the migrations; the test only
 * compresses its chunks.
 */
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { DbService } from '../src/db/db.service';
import { createApp } from '../src/app.factory';
import { COST_DEMAND_KEYS } from '../src/cost/cost.service';
import { StatsService } from '../src/history/stats.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const DAYS = Number(process.env.DEMAND_PERF_DAYS ?? 42);
const H = 3_600_000;
const DAY = 24 * H;
const END = Date.parse('2025-06-01T00:00:00Z');
const START = END - DAYS * DAY;
const KEYS = [...COST_DEMAND_KEYS];
const DEVICES = ['pf-1', 'pf-2', 'pf-3', 'pf-4'];
/** The 10 s statement timeout is the hard limit; the budget is well below it and far above the expected time. */
const BUDGET_MS = 4_000;

describe('Demand / MDI per-bucket peaks on compressed chunks', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let stats: StatsService;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(
        `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
      );
      for (const [i, d] of DEVICES.entries())
        await c.query(
          `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
           VALUES ($1, 's1', $1, 'generic', $2::integer, 'tcp1', true)`,
          [d, 50 + i],
        );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter)
         SELECT d.id, k.key, 'kW', false FROM device d, (VALUES ('p_dmd_present'), ('p_dmd_peak'), ('p_total')) k(key)
          WHERE d.id LIKE 'pf-%'`,
      );
      await c.query(
        `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
         SELECT TIMESTAMPTZ '${new Date(START).toISOString()}' + i * INTERVAL '1 minute', t.id,
                100 + ((i * 37 + t.id * 11) % 211), 90 + ((i * 37 + t.id * 11) % 211),
                100.5 + ((i * 37 + t.id * 11) % 211), 6, 6, 0
           FROM generate_series(0, ${DAYS * 1440 - 1}) i, tag t WHERE t.device_id LIKE 'pf-%'`,
      );
      await c.query(
        `SELECT compress_chunk(ch, if_not_compressed => true) FROM show_chunks('sample_1m') ch`,
      );
      await c.query(
        `CALL refresh_continuous_aggregate('sample_1h', '${new Date(START - DAY).toISOString()}'::timestamptz, '${new Date(END + DAY).toISOString()}'::timestamptz)`,
      );
      await c.query('ANALYZE');
    } finally {
      await c.end();
    }
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    stats = app.get(StatsService);
  }, 1_800_000);

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  /** Runs `fn` while recording the `windowMax` statements (text and parameters) that reach the database. */
  const captureWindowMax = async (fn: () => Promise<unknown>) => {
    const db = app.get(DbService);
    const orig = db.query.bind(db);
    const seen: { text: string; params: unknown[] }[] = [];
    const spy = jest.spyOn(db, 'query').mockImplementation(((
      text: string,
      params: unknown[] = [],
    ) => {
      if (text.includes('WITH ORDINALITY') && text.includes('sample_1m'))
        seen.push({ text, params });
      return orig(text, params);
    }) as typeof db.query);
    try {
      await fn();
    } finally {
      spy.mockRestore();
    }
    return seen;
  };

  /** Distinct chunk relations (not the compressed storage) named anywhere in an EXPLAIN (FORMAT JSON) plan. */
  const chunksInPlan = (node: unknown, out = new Set<string>()): Set<string> => {
    if (Array.isArray(node)) node.forEach((n) => chunksInPlan(n, out));
    else if (node && typeof node === 'object') {
      const o = node as Record<string, unknown>;
      const rel = o['Relation Name'];
      if (typeof rel === 'string' && /^_hyper_\d+_\d+_chunk$/.test(rel)) out.add(rel);
      for (const v of Object.values(o)) chunksInPlan(v, out);
    }
    return out;
  };

  const same = async (windows: { from: Date; to: Date }[], every: number) => {
    const got = await stats.bucketMax(DEVICES, KEYS, windows);
    for (let wi = 0; wi < windows.length; wi += every) {
      const w = windows[wi]!;
      for (const [di, d] of DEVICES.entries()) {
        const want = (await stats.stats(d, KEYS, w.from, w.to)).stats
          .filter((e) => !e.error)
          .map((e) => ({ key: e.key, unit: e.unit, max: e.max, maxAt: e.maxAt }));
        const norm = (xs: typeof want) => [...xs].sort((a, b) => a.key.localeCompare(b.key));
        expect(norm(got[di]![wi]!)).toEqual(norm(want));
      }
    }
  };

  it('24 hourly windows of one day: the plan touches only the chunks of that day, and it is fast', async () => {
    const day0 = END - 10 * DAY;
    const windows = Array.from({ length: 24 }, (_, i) => ({
      from: new Date(day0 + i * H),
      to: new Date(day0 + (i + 1) * H),
    }));
    const t = Date.now();
    const seen = await captureWindowMax(() => stats.bucketMax(DEVICES, KEYS, windows));
    const ms = Date.now() - t;
    console.log(`PERF ${DAYS} days compressed, 24 hourly windows: ${ms} ms`);
    expect(seen).toHaveLength(1);

    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      const total = Number(
        (await c.query<{ n: string }>(`SELECT count(*) AS n FROM show_chunks('sample_1m')`))
          .rows[0]!.n,
      );
      const plan = (
        await c.query<{ 'QUERY PLAN': unknown }>(
          `EXPLAIN (FORMAT JSON) ${seen[0]!.text}`,
          seen[0]!.params,
        )
      ).rows[0]!['QUERY PLAN'];
      const touched = chunksInPlan(plan).size;
      console.log(`PLAN touches ${touched} of ${total} chunks`);
      expect(total).toBeGreaterThanOrEqual(6); // the test is only meaningful with several chunks
      expect(touched).toBeGreaterThan(0);
      expect(touched).toBeLessThanOrEqual(2);
    } finally {
      await c.end();
    }
    expect(ms).toBeLessThan(BUDGET_MS);
    await same(windows, 5);
  });

  it('one window per day over the whole history stays inside the budget', async () => {
    const windows = Array.from({ length: DAYS - 1 }, (_, i) => ({
      from: new Date(START + i * DAY),
      to: new Date(START + (i + 1) * DAY),
    }));
    const t = Date.now();
    await stats.bucketMax(DEVICES, KEYS, windows);
    const ms = Date.now() - t;
    console.log(`PERF ${DAYS} days compressed, ${windows.length} daily windows: ${ms} ms`);
    expect(ms).toBeLessThan(BUDGET_MS * Math.max(1, Math.ceil(DAYS / 42)));
    await same(windows, 7);
  });
});
