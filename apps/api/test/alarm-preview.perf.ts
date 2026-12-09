/**
 * Manual perf check (not part of CI) for POST /alarms/rules/preview (B2.6a2) on a throwaway PostgreSQL/Timescale DB:
 * 200 devices x 3 voltage tags and a power factor tag x 7 days of sample_1m (8.06 M rows, about 1 % of the minutes beyond the setpoint), a
 * threshold rule over all meters that reads the three phase tags (the heaviest preview), a derived unbalance rule and
 * a power-factor rule and a demand rule (pinned incomer). No warm-up read: `first` is the first request of each
 * rule. Reports p50/p95 per rule through the real route (inject, no network, auth off) and exits with
 * code 1 when a p95 is not under 5 s (the card budget).
 * Run from apps/api: DATABASE_URL=<admin dsn> npx ts-node --transpile-only test/alarm-preview.perf.ts
 */
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { SETTING_CONTRACT_MDI_KW } from '@qtech-ems/contracts';
import { SettingsRepository } from '../src/app-db/app.repositories';
import { createFixture } from './db-fixture';

const DEVICES = 200;
const MINUTES = 7 * 1440;
const REQUESTS = 22;
const BUDGET_MS = 5000;
const TO = Date.parse('2025-03-17T00:00:00Z');

async function main(): Promise<void> {
  const fixture = await createFixture(process.env.DATABASE_URL!);
  let failed = false;
  try {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    await c.query(
      `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    await c.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       SELECT 'pp-' || i, 's1', 'P' || i, 'generic', 100 + i, 'tcp1', true FROM generate_series(1, ${DEVICES}) i`,
    );
    await c.query(
      `INSERT INTO tag (device_id, key, unit, is_counter)
       SELECT 'pp-' || i, k, 'V', false FROM generate_series(1, ${DEVICES}) i, unnest(ARRAY['v_an','v_bn','v_cn']) k`,
    );
    await c.query(
      `INSERT INTO tag (device_id, key, unit, is_counter)
       SELECT 'pp-' || i, 'pf_total', '', false FROM generate_series(1, ${DEVICES}) i`,
    );
    // the demand rule reads the incomers: 3 meters with a demand tag (kW)
    await c.query(
      `INSERT INTO tag (device_id, key, unit, is_counter)
       SELECT 'pp-' || i, 'p_dmd_present', 'kW', false FROM generate_series(1, 3) i`,
    );
    const seeded = Date.now();
    await c.query(
      `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
       SELECT TIMESTAMPTZ '2025-03-10T00:00:00Z' + m * INTERVAL '1 minute', t.id,
              CASE WHEN t.key = 'p_dmd_present' THEN 800 WHEN t.key = 'pf_total' THEN 0.95 ELSE 230 END,
              CASE WHEN t.key = 'p_dmd_present' THEN 700 WHEN t.key = 'pf_total' THEN CASE WHEN (m + t.id) % 100 < 2 THEN 0.8 ELSE 0.94 END ELSE 229 END,
              CASE WHEN t.key = 'p_dmd_present' THEN CASE WHEN (m + t.id) % 100 < 3 THEN 1200 ELSE 900 END WHEN t.key = 'pf_total' THEN 0.96 ELSE CASE WHEN (m + t.id) % 100 < 1 THEN 260 ELSE 231 END END,
              6, 6, 0
         FROM tag t, generate_series(0, ${MINUTES - 1}) m WHERE t.device_id LIKE 'pp-%'`,
    );
    // hint bits and statistics of every table the preview reads, as on a running system (autovacuum comes later)
    for (const table of ['sample_1m', 'tag', 'device']) await c.query(`VACUUM (ANALYZE) ${table}`);
    // let the bulk load settle (the write-back of 1 GB of dirty pages would slow the first previews)
    await c.query('CHECKPOINT');
    const n = await c.query('SELECT count(*) FROM sample_1m');
    console.log(`seeded ${n.rows[0].count} rows in ${((Date.now() - seeded) / 1000).toFixed(0)} s`);
    await c.end();

    const app = await createApp(
      {
        databaseUrl: fixture.dsn,
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'off',
        alarmEvalMs: 0, // no engine timers: the bench measures the preview alone
      },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    await app.get(SettingsRepository).put('s1', SETTING_CONTRACT_MDI_KW, { v: 1000 });
    const rules: Record<string, object> = {
      'threshold hi, 3 phase tags, 200 meters': {
        type: 'threshold',
        name: 'V',
        priority: 'high',
        tagKey: 'v_an',
        phaseTagKeys: ['v_an', 'v_bn', 'v_cn'],
        levels: { hi: { setpoint: 250, priority: 'high' }, lo: { setpoint: 200, priority: 'low' } },
        delayOnS: 60,
      },
      'derived v_unbalance, 200 meters': {
        type: 'derived_threshold',
        name: 'U',
        priority: 'medium',
        metric: 'v_unbalance',
        levels: { hi: { setpoint: 2, priority: 'medium' } },
      },
      'demand_mdi 90/100 %, pinned incomer': {
        type: 'demand_mdi',
        name: 'D',
        priority: 'medium',
        source: { mode: 'meter', deviceId: 'pp-1' },
        highPct: 100,
        delayOnS: 60,
      },
      'pf_min 0.9, 200 meters': {
        type: 'pf_min',
        name: 'PF',
        priority: 'low',
        min: 0.9,
        lagOnly: false,
      },
    };
    for (const [label, body] of Object.entries(rules)) {
      const times: number[] = [];
      let count = -1;
      for (let i = 0; i < REQUESTS; i++) {
        // shift the window by i seconds: still 7 days wide, a distinct statement text per request is not needed
        const to = new Date(TO + i * 1000).toISOString();
        const t0 = process.hrtime.bigint();
        const res = await app.inject({
          method: 'POST',
          url: `/api/v1/alarms/rules/preview?to=${to}`,
          headers: { 'x-requested-with': 'ems' },
          payload: body,
        });
        times.push(Number(process.hrtime.bigint() - t0) / 1e6);
        if (res.statusCode !== 200) throw new Error(`${label}: ${res.statusCode} ${res.body}`);
        count = JSON.parse(res.body).count;
      }
      const first = times[0]!; // the first request of a rule: nothing of it is in the cache but what the run left
      const s = times.slice(2).sort((a, b) => a - b); // two warm-up requests
      const p = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
      const ok = p(0.95) < BUDGET_MS;
      failed ||= !ok;
      console.log(
        `${label}: count=${count} requests=${s.length} p50=${p(0.5).toFixed(0)}ms p95=${p(0.95).toFixed(0)}ms first=${first.toFixed(0)}ms max=${s[s.length - 1]!.toFixed(0)}ms ${ok ? 'OK' : 'OVER BUDGET'}`,
      );
    }
    await app.close();
  } finally {
    await fixture.drop();
  }
  if (failed) process.exit(1);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
