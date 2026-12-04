/**
 * Manual perf check (not part of CI): 12 series x 7 days on a throwaway DB (12 devices x 1 tag x 8 days of
 * sample_1m, plus the 1h aggregate). GET /trends over 7 days, window shifted per request so nothing is cached.
 * Run from apps/api: DATABASE_URL=<admin dsn> npx ts-node --transpile-only test/trends.perf.ts
 */
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { createFixture } from './db-fixture';

const DAYS = 8;

async function main(): Promise<void> {
  const fixture = await createFixture(process.env.DATABASE_URL!);
  try {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    await c.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       SELECT 'perf-' || i, 's1', 'P' || i, 'generic', 100 + i, 'tcp1', true FROM generate_series(1, 12) i`,
    );
    await c.query(
      `INSERT INTO tag (device_id, key, unit, is_counter)
       SELECT 'perf-' || i, 'p_total', 'W', false FROM generate_series(1, 12) i`,
    );
    await c.query(
      `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
       SELECT TIMESTAMPTZ '2025-03-01T00:00:00Z' + m * INTERVAL '1 minute', t.id,
              100 + (m % 50), 99 + (m % 50), 101 + (m % 50), 6, 6, 0
         FROM tag t, generate_series(0, ${DAYS} * 1440 - 1) m WHERE t.device_id LIKE 'perf-%'`,
    );
    await c.query(
      `CALL refresh_continuous_aggregate('sample_1h', '2025-03-01T00:00:00Z'::timestamptz, '2025-03-20T00:00:00Z'::timestamptz)`,
    );
    await c.query('ANALYZE sample_1m');
    await c.end();

    const app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const series = Array.from({ length: 12 }, (_, i) => `perf-${i + 1}:p_total`).join(',');
    const times: number[] = [];
    for (let i = 0; i < 55; i++) {
      const f = Date.parse('2025-03-01T00:00:00Z') + i * 1000;
      const from = new Date(f).toISOString();
      const to = new Date(f + 7 * 86_400_000).toISOString();
      const t0 = process.hrtime.bigint();
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/trends?series=${series}&from=${from}&to=${to}`,
      });
      times.push(Number(process.hrtime.bigint() - t0) / 1e6);
      if (res.statusCode !== 200) throw new Error(res.body);
    }
    const s = times.slice(5).sort((a, b) => a - b); // drop 5 warm-up requests
    const p = (q: number): string =>
      s[Math.min(s.length - 1, Math.floor(q * s.length))]!.toFixed(1);
    console.log(
      `series=12 span=7d requests=${s.length} p50=${p(0.5)}ms p95=${p(0.95)}ms max=${s[s.length - 1]!.toFixed(1)}ms (budget p95 <= 1500ms)`,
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
