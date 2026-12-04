/**
 * Manual perf check (not part of CI) against the EMS-DOC-003 section 5 budgets, on a throwaway DB:
 * 50 devices, a three-level hierarchy over all of them, 25 h of analog minutes (10 tags each) and
 * 3 days of per-minute energy counters. Reports p50/p95 per endpoint (inject, no network) and the
 * login time (argon2).
 * Run from apps/api: DATABASE_URL=<admin dsn> npx ts-node --transpile-only test/perf.ts
 * `--alarm-host` runs only the alarm engine host bench (no database): npx ts-node --transpile-only test/perf.ts --alarm-host
 */
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { PasswordService } from '../src/auth/password.service';
import { alarmHostBench } from './alarm-host.perf';
import { createFixture } from './db-fixture';

const node = (
  id: string,
  parentId: string | null,
  kind: string,
  extra: Record<string, unknown> = {},
) => ({ id, parentId, kind, name: `Name ${id}`, ...extra });

const stats = (times: number[]) => {
  const s = [...times].sort((a, b) => a - b);
  const p = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  return { n: s.length, p50: p(0.5), p95: p(0.95), max: s[s.length - 1] };
};

async function main(): Promise<void> {
  if (process.argv.includes('--alarm-host')) return alarmHostBench();
  const fixture = await createFixture(process.env.DATABASE_URL!);
  try {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    await c.query(
      `SELECT alter_job(job_id, scheduled => false)
         FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    await c.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       SELECT 'perf-' || i, 's1', 'P' || i, 'generic', 100 + i, 'tcp1', true FROM generate_series(1, 50) i`,
    );
    await c.query(
      `INSERT INTO tag (device_id, key, unit, is_counter)
       SELECT 'perf-' || i, 'k' || k, 'W', false FROM generate_series(1, 50) i, generate_series(1, 10) k`,
    );
    await c.query(
      `INSERT INTO tag (device_id, key, unit, is_counter)
       SELECT 'perf-' || i, 'e_import', 'Wh', true FROM generate_series(1, 50) i`,
    );
    await c.query(
      `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
       SELECT TIMESTAMPTZ '2025-03-10T00:00:00Z' + m * INTERVAL '1 minute', t.id,
              CASE WHEN (m + t.id) % 17 = 0 THEN NULL ELSE 1 END,
              CASE WHEN (m + t.id) % 17 = 0 THEN NULL ELSE 1 END,
              CASE WHEN (m + t.id) % 17 = 0 THEN NULL ELSE 1 END,
              CASE WHEN (m + t.id) % 17 = 0 THEN 0 ELSE 6 END, 6,
              CASE WHEN (m + t.id) % 17 = 0 THEN 2 ELSE 0 END
         FROM tag t, generate_series(0, 1439 + 60) m
        WHERE t.device_id LIKE 'perf-%' AND NOT t.is_counter`,
    );
    await c.query(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT TIMESTAMPTZ '2025-03-10T19:00:00Z' + i * INTERVAL '1 minute', t.id, 1000 + 5 * i, 0
         FROM tag t, generate_series(0, 4320) i
        WHERE t.device_id LIKE 'perf-%' AND t.is_counter`,
    );
    await c.query(
      `SELECT ems_compute_energy('2025-03-10T00:00:00Z'::timestamptz, '2025-03-14T00:00:00Z'::timestamptz)`,
    );
    for (const cagg of ['energy_1h', 'energy_1d']) {
      await c.query(
        `CALL refresh_continuous_aggregate('${cagg}', '2025-03-01T00:00:00Z'::timestamptz, '2025-03-20T00:00:00Z'::timestamptz)`,
      );
    }
    await c.query('ANALYZE');
    const rows = await c.query(
      `SELECT (SELECT count(*) FROM sample_1m) AS s, (SELECT count(*) FROM counter_reading) AS c`,
    );
    await c.end();

    const app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    // site > 5 areas > 2 feeders each > 5 meters each = 50 meters; each feeder has a total meter.
    const nodes = [node('plant', null, 'site')];
    let d = 1;
    for (let a = 1; a <= 5; a++) {
      nodes.push(node(`area-${a}`, 'plant', 'area'));
      for (let f = 1; f <= 2; f++) {
        nodes.push(node(`feed-${a}-${f}`, `area-${a}`, 'feeder'));
        for (let m = 1; m <= 5; m++) {
          nodes.push(
            node(`m-${a}-${f}-${m}`, `feed-${a}-${f}`, 'meter', {
              deviceId: `perf-${d++}`,
              ...(m === 1 ? { isTotal: true } : {}),
            }),
          );
        }
      }
    }
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: { 'if-match': '0', 'content-type': 'application/json' },
      payload: JSON.stringify({ siteId: 's1', nodes }),
    });
    if (put.statusCode !== 200) throw new Error(`PUT /hierarchy ${put.statusCode}: ${put.body}`);

    const measure = async (label: string, url: (i: number) => string, runs = 105) => {
      const times: number[] = [];
      for (let i = 0; i < runs; i++) {
        const t0 = process.hrtime.bigint();
        const res = await app.inject({ method: 'GET', url: url(i) });
        times.push(Number(process.hrtime.bigint() - t0) / 1e6);
        if (res.statusCode !== 200) throw new Error(`${label}: ${res.statusCode} ${res.body}`);
      }
      const s = stats(times.slice(5)); // drop 5 warm-up requests
      console.log(
        `${label.padEnd(34)} n=${s.n} p50=${s.p50.toFixed(1)}ms p95=${s.p95.toFixed(1)}ms max=${s.max.toFixed(1)}ms`,
      );
    };
    // A window shifted by i seconds gives every request a distinct cache key.
    const win = (i: number, spanMs: number) => {
      const f = Date.parse('2025-03-10T00:00:00Z') + i * 1000;
      return `from=${new Date(f).toISOString()}&to=${new Date(f + spanMs).toISOString()}`;
    };
    console.log(`seed: sample_1m=${rows.rows[0].s} counter_reading=${rows.rows[0].c}`);
    await measure('GET /hierarchy (51 nodes)', () => '/api/v1/hierarchy?siteId=s1');
    await measure(
      'GET /data-health site, 24 h',
      (i) => `/api/v1/data-health?${win(i, 86_400_000)}`,
    );
    await measure(
      'GET /data-health nodeId=plant, 24 h',
      (i) => `/api/v1/data-health?nodeId=plant&siteId=s1&${win(i, 86_400_000)}`,
    );
    await measure(
      'GET energy-balance plant, 1 day/hour',
      (i) =>
        `/api/v1/nodes/plant/energy-balance?siteId=s1&grain=hour&tagKey=e_import&${win(i + 19 * 3600, 86_400_000)}`,
    );
    await measure(
      'GET energy-balance area-1, 3 days/day',
      (i) =>
        `/api/v1/nodes/area-1/energy-balance?siteId=s1&grain=day&tagKey=e_import&${win(i + 19 * 3600, 3 * 86_400_000)}`,
    );

    const pw = new PasswordService();
    const hash = await pw.hash('Perf-Check-Password-1');
    const lt: number[] = [];
    for (let i = 0; i < 12; i++) {
      const t0 = process.hrtime.bigint();
      await pw.verify(hash, 'Perf-Check-Password-1');
      lt.push(Number(process.hrtime.bigint() - t0) / 1e6);
    }
    const l = stats(lt.slice(2));
    console.log(
      `${'argon2 verify (login core)'.padEnd(34)} n=${l.n} p50=${l.p50.toFixed(1)}ms p95=${l.p95.toFixed(1)}ms`,
    );
    await app.close();
  } finally {
    await fixture.drop();
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
