// QA against the REAL API (AUTH=off, loopback) on a throwaway database.
//
//   pnpm --filter web qa:live        (after `pnpm -r build` so apps/api/dist and packages/contracts/dist exist)
//
// What it does, and always undoes:
//   1. creates a throwaway database `ems_qa_live_<random>` on the local test cluster (port 5433; the password
//      is read from %USERPROFILE%\.qtech-ems\pgtest5433.txt and never printed),
//   2. applies db/migrations, seeds a site, four meters, 3 days of readings, computed energy, events,
//      and imports tools/demo/hierarchy.emssim.json,
//   3. starts the built API on a free loopback port (LIVE_URL=off: it does not touch any collector),
//   4. runs the @qa Playwright project against `vite preview` (production build) proxying /api to that API,
//   5. stops the API and DROPS the database, whatever happened.
//
// The @qa suite runs over the v2 routes (V2_ROUTES), which is the blocking run. `--v1` (pnpm qa:live:v1) runs the
// legacy v1 routes instead and is non-blocking: it prints its finding count and always exits 0. Both seed the two
// library items the v2 routes open (/alarms/views/<id>, /trends/my/<id>).
// It never touches the demo stack (3118/9118/ems_demo), port 5432/ems_dev, or any collector/simulator.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const webRoot = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const repo = path.resolve(webRoot, '..', '..');
const apiDir = path.join(repo, 'apps', 'api');
const { Client } = createRequire(path.join(apiDir, 'package.json'))('pg');

const PG_PORT = 5433;
const FORBIDDEN_PORTS = new Set([3118, 9118, 5030, 5031, 5432, 9108, 5020, 5021]);
const dbName = `ems_qa_live_${randomBytes(4).toString('hex')}`;
const SITE = 'qa-site';
const V1 = process.argv.includes('--v1');
const passArgs = process.argv.slice(2).filter((a) => a !== '--v1');
// Same ids and names as QA_ALARM_VIEW / QA_TREND in e2e/support/routes.ts and the mock library fixture. The API
// generates the id of a new library item, so the items are created through the API and then re-keyed (ids are uuids).
const QA_ITEMS = [
  {
    id: '5eeda000-0000-4000-8000-00000000a001',
    body: {
      kind: 'alarm_view',
      scope: 'shared',
      name: 'QA alarm view',
      doc: { schemaVersion: 1, view: 'recent' },
    },
  },
  {
    id: '5eed1000-0000-4000-8000-000000000001',
    body: {
      kind: 'trend',
      scope: 'shared',
      name: 'QA saved trend',
      doc: {
        schemaVersion: 1,
        series: [{ source: { kind: 'device', id: 'mtr-10' }, tagKey: 'p_total' }],
        period: 'last_24h',
      },
    },
  },
];

const password = fs
  .readFileSync(path.join(os.homedir(), '.qtech-ems', 'pgtest5433.txt'), 'utf8')
  .split(/\r?\n/)[0]
  .trim();
const dsnFor = (db) =>
  `postgres://postgres:${encodeURIComponent(password)}@127.0.0.1:${PG_PORT}/${db}`;
// For command-line arguments (visible in the process list): no password, the child reads PGPASSWORD.
const argDsnFor = (db) => `postgres://postgres@127.0.0.1:${PG_PORT}/${db}`;

function freePort(start) {
  return new Promise((resolve, reject) => {
    const tryPort = (p) => {
      if (FORBIDDEN_PORTS.has(p)) return tryPort(p + 1);
      const s = net.createServer();
      s.once('error', () => tryPort(p + 1));
      s.listen(p, '127.0.0.1', () => s.close(() => resolve(p)));
    };
    if (start > 65000) reject(new Error('no free port'));
    tryPort(start);
  });
}

// --- seed data -------------------------------------------------------------------------------------
// Same meters the mock engine simulates, so route headings match: [unit_id, name, baseKw, pf, online]
const METERS = [
  [10, 'Main Incomer', 392, 0.96, true],
  [11, 'Compressor Room', 228, 0.89, true],
  [12, 'HVAC Plant', 152, 0.93, true],
  [13, 'Workshop', 36, 0.91, false],
];
// key -> [unit, counter, expression over kw/pf/k]; kw is the meter's instantaneous kW.
const TAGS = {
  p_total: ['kW', false, 'kw'],
  p_a: ['kW', false, 'kw/3*1.02'],
  p_b: ['kW', false, 'kw/3'],
  p_c: ['kW', false, 'kw/3*0.98'],
  q_total: ['kVAR', false, 'kw*0.3'],
  s_total: ['kVA', false, 'kw/pf'],
  p_dmd_present: ['kW', false, 'kw*1.04'],
  p_dmd_peak: ['kW', false, 'kw*1.2'],
  v_an: ['V', false, '231.5'],
  v_bn: ['V', false, '230.2'],
  v_cn: ['V', false, '229.1'],
  v_ln_avg: ['V', false, '230.3'],
  v_ab: ['V', false, '399.1'],
  v_bc: ['V', false, '398.4'],
  v_ca: ['V', false, '397.9'],
  v_ll_avg: ['V', false, '398.5'],
  i_a: ['A', false, 'kw*1000/(1.732*400*pf)*1.02'],
  i_b: ['A', false, 'kw*1000/(1.732*400*pf)'],
  i_c: ['A', false, 'kw*1000/(1.732*400*pf)*0.98'],
  i_n: ['A', false, 'kw*1000/(1.732*400*pf)*0.05'],
  i_avg: ['A', false, 'kw*1000/(1.732*400*pf)'],
  pf_total: [null, false, 'pf'],
  freq: ['Hz', false, '50.01'],
  e_act_del: ['Wh', true, null],
  e_act_rec: ['Wh', true, null],
  e_react_del: ['VARh', true, null],
  e_react_rec: ['VARh', true, null],
};
const COUNTER_SHARE = { e_act_del: 1, e_act_rec: 0.01, e_react_del: 0.3, e_react_rec: 0.004 };

async function seed(c) {
  await c.query(`INSERT INTO site (id, name) VALUES ($1, 'QA Plant')`, [SITE]);
  for (const [unit, name, , , online] of METERS) {
    const id = `mtr-${unit}`;
    await c.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ($1, $2, $3, 'generic', $4, 'tcp1', true)`,
      [id, SITE, name, unit],
    );
    for (const [key, [u, counter]] of Object.entries(TAGS))
      await c.query(`INSERT INTO tag (device_id, key, unit, is_counter) VALUES ($1, $2, $3, $4)`, [
        id,
        key,
        u,
        counter,
      ]);
    // Offline meter: its last good data is 2 hours old; the others run up to now.
    const endExpr = online ? 'now()' : `now() - interval '2 hours'`;
    const [, , baseKw, pf] = METERS.find((m) => m[0] === unit);
    // kw(t): daily load shape + a slow wobble, so trends look like a plant and never go flat.
    const kw = `(${baseKw} * (0.78 + 0.18 * sin((extract(epoch from g.t) - 6*3600) / 86400 * 2 * pi())
                 + 0.03 * sin(extract(epoch from g.t) / 540.0 + ${unit})))`;
    for (const [key, [, counter, expr]] of Object.entries(TAGS)) {
      if (counter) continue;
      const e = expr.replaceAll('kw', 'k.kw').replaceAll('pf', String(pf));
      // 1-minute aggregates for 3 days, and raw samples for the last 6 hours (every 10 s).
      await c.query(
        `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
         SELECT date_trunc('minute', g.t), t.id, v.val, v.val * 0.99, v.val * 1.01, 6, 6, 0
           FROM tag t, generate_series(date_trunc('minute', ${endExpr}) - interval '3 days',
                                       date_trunc('minute', ${endExpr}), interval '1 minute') AS g(t),
                LATERAL (SELECT ${kw} AS kw) k,
                LATERAL (SELECT (${e})::float8 AS val) v
          WHERE t.device_id = $1 AND t.key = $2`,
        [`mtr-${unit}`, key],
      );
      await c.query(
        `INSERT INTO sample (time, tag_id, value, quality)
         SELECT g.t, t.id, v.val, 0
           FROM tag t, generate_series(${endExpr} - interval '6 hours', ${endExpr}, interval '10 seconds') AS g(t),
                LATERAL (SELECT ${kw} AS kw) k,
                LATERAL (SELECT (${e})::float8 AS val) v
          WHERE t.device_id = $1 AND t.key = $2`,
        [`mtr-${unit}`, key],
      );
    }
    // Cumulative counters, one reading every minute for 3 days: integral of the load shape (Wh).
    for (const [key, share] of Object.entries(COUNTER_SHARE)) {
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT g.t, t.id,
                round(1250000 * ${unit - 9} + ${share} * ${baseKw} * 1000 *
                  ((extract(epoch from g.t) - extract(epoch from ${endExpr} - interval '3 days')) / 3600.0) * 0.78),
                0
           FROM tag t, generate_series(date_trunc('minute', ${endExpr}) - interval '3 days',
                                       date_trunc('minute', ${endExpr}), interval '1 minute') AS g(t)
          WHERE t.device_id = $1 AND t.key = $2`,
        [`mtr-${unit}`, key],
      );
    }
  }
  // Events: a spread over the last week, newest first when read back.
  await c.query(
    `INSERT INTO event (id, time, device_id, kind, detail)
     SELECT gen_random_uuid(), now() - (i * interval '97 minutes'),
            CASE WHEN i % 7 = 0 THEN NULL ELSE 'mtr-' || (10 + i % 4) END,
            (ARRAY['comm_fail','comm_restored','counter_reset','block_split','config_changed','service_start'])[1 + i % 6],
            jsonb_build_object('n', i, 'reason', 'timeout')
       FROM generate_series(1, 60) AS i`,
  );
  // Background jobs must not race the seeded data.
  await c.query(
    `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
  );
  await c.query(`SELECT ems_compute_energy(now() - interval '4 days', now())`);
  for (const agg of ['sample_1h', 'sample_1d', 'energy_1h', 'energy_1d'])
    await c.query(
      `CALL refresh_continuous_aggregate('${agg}', now() - interval '5 days', now() + interval '1 day')`,
    );
}

// --- lifecycle -------------------------------------------------------------------------------------
let api = null;
let admin = null;
let cleaned = false;
async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  if (api && !api.killed) {
    // taskkill /T so the node child tree goes down with the shell wrapper.
    if (process.platform === 'win32')
      spawnSync('taskkill', ['/PID', String(api.pid), '/T', '/F'], { stdio: 'ignore' });
    else api.kill('SIGTERM');
  }
  if (admin) {
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      console.log(`dropped database ${dbName}`);
    } catch (e) {
      console.error(`could not drop ${dbName}: ${e.message}`);
    }
    await admin.end().catch(() => undefined);
  }
}
for (const sig of ['SIGINT', 'SIGTERM'])
  process.on(sig, () => void cleanup().finally(() => process.exit(130)));

async function main() {
  for (const f of [path.join(apiDir, 'dist', 'main.js'), path.join(apiDir, 'dist', 'cli.js')])
    if (!fs.existsSync(f)) throw new Error('API is not built: run pnpm -r build first');

  admin = new Client({ connectionString: dsnFor('postgres') });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  console.log(`created throwaway database ${dbName} on port ${PG_PORT}`);
  const dsn = dsnFor(dbName);

  const mig = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      path.join(repo, 'db', 'scripts', 'apply-migrations.ps1'),
      '-Dsn',
      argDsnFor(dbName),
      '-Direction',
      'up',
    ],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: password } },
  );
  if (mig.status !== 0)
    throw new Error(
      `migrations failed:\n${mig.stdout}\n${mig.stderr}`.replaceAll(password, '****'),
    );

  const c = new Client({ connectionString: dsn });
  await c.connect();
  try {
    await seed(c);
  } finally {
    await c.end();
  }
  console.log('seeded site, 4 meters, readings, energy and events');

  const env = { ...process.env, DATABASE_URL: dsn };
  const imp = spawnSync(
    'node',
    [
      'dist/cli.js',
      'hierarchy',
      'import',
      path.join(repo, 'tools', 'demo', 'hierarchy.emssim.json'),
      '--site',
      SITE,
    ],
    { cwd: apiDir, env, encoding: 'utf8' },
  );
  if (imp.status !== 0)
    throw new Error(
      `hierarchy import failed:\n${imp.stdout}\n${imp.stderr}`.replaceAll(password, '****'),
    );

  const apiPort = await freePort(3400 + Math.floor(Math.random() * 400));
  api = spawn('node', ['dist/main.js'], {
    cwd: apiDir,
    env: {
      ...env,
      API_HOST: '127.0.0.1',
      API_PORT: String(apiPort),
      AUTH: 'off',
      LIVE_URL: 'off',
      // Seeded data ends when seeding ran, with no collector behind it: widen the "online" window so the
      // three running meters stay online for the whole run (the offline meter is 2 h stale).
      ONLINE_THRESHOLD_S: '3600',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let apiLog = '';
  api.stdout.on('data', (d) => (apiLog += d));
  api.stderr.on('data', (d) => (apiLog += d));
  const base = `http://127.0.0.1:${apiPort}`;
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${base}/api/v1/health`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (i > 60) throw new Error(`API did not start:\n${apiLog.replaceAll(password, '****')}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  console.log(`API up on ${base} (AUTH=off, LIVE_URL=off)`);

  // Library items for the v2 routes: created through the API (validated, owner row made), then given the fixed id.
  const k = new Client({ connectionString: dsn });
  await k.connect();
  try {
    for (const q of QA_ITEMS) {
      const r = await fetch(`${base}/api/v1/library/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(q.body),
      });
      if (r.status !== 201)
        throw new Error(`seeding ${q.body.kind} failed: ${r.status} ${await r.text()}`);
      const { id } = await r.json();
      // Postgres only (app.library_item; the MSSQL app schema differs). Exactly one row must be re-keyed.
      const up = await k.query(`UPDATE app.library_item SET id = $1 WHERE id = $2`, [q.id, id]);
      if (up.rowCount !== 1)
        throw new Error(`re-keying ${q.body.kind} changed ${up.rowCount} rows`);
    }
  } finally {
    await k.end();
  }
  console.log('seeded library items: one alarm_view and one trend');

  const e2ePort = await freePort(4700 + Math.floor(Math.random() * 200));
  const outName = process.env.QA_OUT ?? (V1 ? 'qa-report-live-v1' : 'qa-report-live');
  const out = path.join(webRoot, 'e2e', outName);
  fs.rmSync(out, { recursive: true, force: true });
  const res = spawnSync('pnpm', ['exec', 'playwright', 'test', '--project=qa', ...passArgs], {
    cwd: webRoot,
    env: {
      ...process.env,
      QA_LIVE: '1',
      QA_OUT: outName,
      ...(V1 ? { QA_UI: 'v1' } : {}),
      VITE_API_TARGET: base,
      E2E_PORT: String(e2ePort),
    },
    stdio: 'inherit',
    shell: true,
  });
  const summary = path.join(out, 'summary.md');
  if (fs.existsSync(summary)) console.log(`\nQA summary: ${summary}`);
  const report = path.join(out, 'report.json');
  if (fs.existsSync(report)) {
    const t = JSON.parse(fs.readFileSync(report, 'utf8')).totals;
    console.log(
      `QA ${V1 ? 'v1' : 'v2'} live finding count: ${t.findings} (errors ${t.errors}, warnings ${t.warnings}, allowlisted ${t.allowlisted}) over ${t.runs} runs`,
    );
  }
  if (V1) {
    if (res.status === null || res.error)
      console.log(
        `qa:live:v1: Playwright did not finish (${res.error?.message ?? res.signal ?? 'no exit status'}); the count above may be missing. Non-blocking: exiting 0.`,
      );
    else if (res.status) console.log('qa:live:v1 is non-blocking: exiting 0.');
    return 0;
  }
  return res.status ?? 1;
}

let code = 1;
try {
  code = await main();
} catch (e) {
  console.error(String(e.message ?? e).replaceAll(password, '****'));
} finally {
  await cleanup();
}
process.exit(code);
