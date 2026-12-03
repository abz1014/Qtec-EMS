/**
 * Manual perf check (not part of CI): 50 devices x 10 analog tags x 25 h of sample_1m on a
 * throwaway DB; GET /data-health over 24 h with the cache bypassed (distinct `to` per request).
 * Run from apps/api: DATABASE_URL=<admin dsn> npx ts-node --transpile-only test/data-health.perf.ts
 */
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { createFixture } from './db-fixture';

async function main(): Promise<void> {
  const fixture = await createFixture(process.env.DATABASE_URL!);
  try {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    await c.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       SELECT 'perf-' || i, 's1', 'P' || i, 'generic', 100 + i, 'tcp1', true FROM generate_series(1, 50) i`,
    );
    await c.query(
      `INSERT INTO tag (device_id, key, unit, is_counter)
       SELECT 'perf-' || i, 'k' || k, 'W', false FROM generate_series(1, 50) i, generate_series(1, 10) k`,
    );
    // ~6% of minutes are comm-fail (n_good = 0).
    await c.query(
      `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
       SELECT TIMESTAMPTZ '2025-03-10T00:00:00Z' + m * INTERVAL '1 minute', t.id,
              CASE WHEN (m + t.id) % 17 = 0 THEN NULL ELSE 1 END,
              CASE WHEN (m + t.id) % 17 = 0 THEN NULL ELSE 1 END,
              CASE WHEN (m + t.id) % 17 = 0 THEN NULL ELSE 1 END,
              CASE WHEN (m + t.id) % 17 = 0 THEN 0 ELSE 6 END, 6,
              CASE WHEN (m + t.id) % 17 = 0 THEN 2 ELSE 0 END
         FROM tag t, generate_series(0, 1439 + 60) m WHERE t.device_id LIKE 'perf-%'`,
    );
    await c.query('ANALYZE sample_1m');
    const n = await c.query('SELECT count(*) FROM sample_1m');
    await c.end();

    const app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const times: number[] = [];
    for (let i = 0; i < 205; i++) {
      // Shift the window by i seconds: exactly 24 h wide, distinct cache key per request.
      const f = Date.parse('2025-03-10T00:00:00Z') + i * 1000;
      const from = new Date(f).toISOString();
      const to = new Date(f + 86_400_000).toISOString();
      const t0 = process.hrtime.bigint();
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/data-health?from=${from}&to=${to}`,
      });
      times.push(Number(process.hrtime.bigint() - t0) / 1e6);
      if (res.statusCode !== 200) throw new Error(res.body);
    }
    const s = times.slice(5).sort((a, b) => a - b); // drop 5 warm-up requests
    const p = (q: number): string => s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(1);
    console.log(
      `rows=${n.rows[0].count} requests=${s.length} p50=${p(0.5)}ms p95=${p(0.95)}ms max=${s[s.length - 1].toFixed(1)}ms`,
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
