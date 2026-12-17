/**
 * Manual perf check (not part of CI), B5.4e: 50 meters on a throwaway DB (31 days of 1-minute energy counters and
 * 7 days of 1-minute demand). Measures, through the real HTTP API (inject):
 *   - Energy Usage preview, 31 days, day rollup, 50 meters (p95 over 12 requests; budget 10 s)
 *   - the same report as a CSV run (budget 20 s) with the event-loop delay sampled during it (p99 budget 100 ms)
 *   - Demand / MDI preview, 7 days, hourly, 50 meters (budget 10 s; the per-bucket StatsService calls are the risk)
 * Run from apps/api: DATABASE_URL=<admin dsn> npx ts-node --transpile-only test/reports.perf.ts
 * or, without ts-node: jest --config jest.e2e.config.js --runInBand --testMatch with the path of this file
 */
import { randomBytes } from 'node:crypto';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE } from '@qtech-ems/contracts';
import type { ReportModel } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { renderPdf } from '../src/reports/render/pdf';
import { renderXlsx } from '../src/reports/render/xlsx';
import { mockupModel } from '../src/reports/report.fixtures';
import { createFixture } from './db-fixture';

const N = 50;
const sources = Array.from({ length: N }, (_, i) => ({ kind: 'device', id: `perf-${i + 1}` }));

/**
 * B-4: a 10 000-row PDF and XLSX (6 number columns) render in this process. The event loop must never be blocked
 * longer than MAX_BLOCK_MS (the renderers yield every few hundred rows; before the column-width sampling fix one
 * PDF blocked the API for 7 to 69 s). Budget: 200 ms for the longest gap between two 1 ms timer ticks.
 */
const MAX_BLOCK_MS = 200;
async function renderBlockBudget(): Promise<void> {
  const rows = Array.from({ length: 10_000 }, (_, r) => [
    `Meter ${r} feeder incomer`,
    ...Array.from({ length: 6 }, (_, c) => (r * 7 + c) * 1.2345),
  ]);
  const model: ReportModel = mockupModel({
    table: {
      headers: ['Meter', ...Array.from({ length: 6 }, (_, c) => `Value ${c} (kWh)`)],
      rows,
      totalRow: ['Total', 1, 2, 3, 4, 5, 6],
    },
  });
  for (const [name, render] of [
    ['pdf', () => renderPdf(model)],
    ['xlsx', () => renderXlsx(model)],
  ] as const) {
    let last = performance.now();
    let maxGap = 0;
    const tick = setInterval(() => {
      const n = performance.now();
      maxGap = Math.max(maxGap, n - last);
      last = n;
    }, 1);
    const t0 = performance.now();
    const bytes = await render();
    clearInterval(tick);
    console.log(
      `${name} 10k rows: ${(performance.now() - t0).toFixed(0)} ms, ${(bytes.length / 1024).toFixed(0)} KiB, longest event-loop block ${maxGap.toFixed(0)} ms (budget ${MAX_BLOCK_MS})`,
    );
    if (maxGap > MAX_BLOCK_MS) throw new Error(`${name} blocked the event loop for ${maxGap} ms`);
  }
}

async function main(): Promise<void> {
  await renderBlockBudget();
  const fixture = await createFixture(process.env.DATABASE_URL!);
  try {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    await c.query(
      `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    await c.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       SELECT 'perf-' || i, 's1', 'Perf ' || i, 'generic', 100 + i, 'tcp1', true FROM generate_series(1, ${N}) i`,
    );
    await c.query(
      `INSERT INTO tag (device_id, key, unit, is_counter)
       SELECT 'perf-' || i, 'e_act_del', 'Wh', true FROM generate_series(1, ${N}) i`,
    );
    await c.query(
      `INSERT INTO tag (device_id, key, unit, is_counter)
       SELECT 'perf-' || i, k, 'kW', false FROM generate_series(1, ${N}) i, unnest(ARRAY['p_dmd_present','p_dmd_peak','p_total']) k`,
    );
    // 31 days of counters from 2026-10-10 00:00 PKT
    await c.query(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT TIMESTAMPTZ '2026-10-09T19:00:00Z' + i * INTERVAL '1 minute', t.id, 1000000 + (20 + t.id % 40) * i, 0
         FROM generate_series(0, 31 * 1440) i, tag t WHERE t.key = 'e_act_del'`,
    );
    // 7 days of demand from 2026-11-02 00:00 PKT
    await c.query(
      `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
       SELECT TIMESTAMPTZ '2026-11-01T19:00:00Z' + m * INTERVAL '1 minute', t.id,
              100 + (m % 50), 99 + (m % 50), 101 + (m % 50) + (t.id % 7), 6, 6, 0
         FROM tag t, generate_series(0, 7 * 1440) m WHERE t.key IN ('p_dmd_present','p_dmd_peak','p_total')`,
    );
    await c.query(
      `SELECT ems_compute_energy('2026-10-09T00:00:00Z'::timestamptz, '2026-11-12T00:00:00Z'::timestamptz)`,
    );
    for (const cagg of ['energy_1h', 'energy_1d', 'sample_1h']) {
      await c.query(
        `CALL refresh_continuous_aggregate('${cagg}', '2026-10-01T00:00:00Z'::timestamptz, '2026-11-15T00:00:00Z'::timestamptz)`,
      );
    }
    await c.query('ANALYZE');
    await c.end();

    const app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      weatherEnabled: false,
      alarmEvalMs: 0,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const u = await app
      .get(UserRepository)
      .create({ username: 'perf', displayName: 'Perf', role: 'engineer', passwordHash: '!' });
    const token = randomBytes(32).toString('base64url');
    await app.get(SessionRepository).create({
      tokenHash: hashToken(token),
      userId: u.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      ip: null,
      userAgent: null,
    });
    const call = async (method: 'GET' | 'POST', url: string, body?: unknown) => {
      const res = await app.inject({
        method,
        url: `/api/v1${url}`,
        headers: {
          [CSRF_HEADER]: CSRF_VALUE,
          cookie: `${SESSION_COOKIE}=${token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
      });
      return { status: res.statusCode, text: res.body };
    };

    const nodes = [
      { id: 'plant', parentId: null, kind: 'site', name: 'Plant' },
      { id: 'hall', parentId: 'plant', kind: 'area', name: 'Hall' },
      ...Array.from({ length: N }, (_, i) => ({
        id: `m${i + 1}`,
        parentId: 'hall',
        kind: 'meter',
        name: `Perf ${i + 1}`,
        deviceId: `perf-${i + 1}`,
      })),
    ];
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: {
        [CSRF_HEADER]: CSRF_VALUE,
        'if-match': '0',
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE}=${token}`,
      },
      payload: JSON.stringify({ siteId: 's1', nodes }),
    });
    if (put.statusCode !== 200) throw new Error(`hierarchy ${put.statusCode}: ${put.body}`);

    const energy = (shift: number) => ({
      template: 'energy_usage',
      sources,
      period: 'custom',
      // 31 days, shifted by a minute per request so nothing is served from a cache
      from: new Date(Date.parse('2026-10-09T19:00:00Z') + shift * 60_000).toISOString(),
      to: new Date(Date.parse('2026-11-09T19:00:00Z') + shift * 60_000).toISOString(),
      rollup: 'day',
    });
    const times: number[] = [];
    for (let i = 0; i < 12; i++) {
      const t0 = process.hrtime.bigint();
      const r = await call('POST', '/reports/preview', energy(i));
      times.push(Number(process.hrtime.bigint() - t0) / 1e6);
      if (r.status !== 200) throw new Error(`energy preview ${r.status}: ${r.text}`);
    }
    const s = [...times].sort((a, b) => a - b);
    const p = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))]!.toFixed(0);
    console.log(`energy preview 31d day x${N}: p50=${p(0.5)}ms p95=${p(0.95)}ms max=${p(1)}ms`);

    const h = monitorEventLoopDelay({ resolution: 10 });
    h.enable();
    const t0 = Date.now();
    const posted = await call('POST', '/reports/runs', { params: energy(0), format: 'csv' });
    if (posted.status !== 202) throw new Error(`run ${posted.status}: ${posted.text}`);
    const id = JSON.parse(posted.text).id as string;
    let status = 'queued';
    while (status === 'queued' || status === 'running') {
      await new Promise((r) => setTimeout(r, 50));
      status = JSON.parse((await call('GET', `/reports/runs/${id}`)).text).status;
    }
    const runMs = Date.now() - t0;
    h.disable();
    console.log(
      `csv run 31d day x${N}: ${status} in ${runMs}ms; event-loop delay p99=${(h.percentile(99) / 1e6).toFixed(1)}ms max=${(h.max / 1e6).toFixed(1)}ms`,
    );

    const t1 = Date.now();
    const demand = await call('POST', '/reports/preview', {
      template: 'demand_mdi',
      sources,
      period: 'custom',
      from: '2026-11-02T00:00:00+05:00',
      to: '2026-11-09T00:00:00+05:00',
      rollup: 'hour',
    });
    console.log(
      `demand preview 7d hourly x${N}: status ${demand.status} in ${Date.now() - t1}ms${demand.status === 200 ? '' : ` (${demand.text.slice(0, 160)})`}`,
    );
    await app.close();
  } finally {
    await fixture.drop();
  }
}
// Under jest (jest with this file as --testMatch) the run is a test;
// plain `ts-node --transpile-only` runs it directly.
declare const it: ((name: string, fn: () => Promise<void>, timeout: number) => void) | undefined;
if (typeof it === 'function') it('reports perf', main, 900_000);
else
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
