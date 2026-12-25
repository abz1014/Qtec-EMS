import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  CSRF_HEADER,
  CSRF_VALUE,
  ROLES,
  Role,
  SESSION_COOKIE,
  SETTING_CONTRACT_MDI_KW,
} from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { BillingService } from '../src/billing/billing.service';
import {
  SessionRepository,
  SettingsRepository,
  UserRepository,
} from '../src/app-db/app.repositories';
import http from 'node:http';
import { PreviewDb, PreviewJob } from '../src/db/preview-db';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

/** The 7-day window of the fixture: minute 0 is FROM, minute 10080 is TO (excluded). */
const FROM = '2025-03-10T00:00:00Z';
const TO = '2025-03-17T00:00:00Z';
const MINUTES = 7 * 1440;
const SLEEP = 'SELECT pg_sleep(30)';
const UNSUPPORTED = 'Preview is not available for this rule type';

type Cell = [min: number, max: number, avg: number] | null;
const range = (a: number, b: number, c: Cell): Record<string, Cell> =>
  Object.fromEntries(Array.from({ length: b - a + 1 }, (_, k) => [String(a + k), c]));

describe('POST /alarms/rules/preview (B2.6a2)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let pg: Client;
  const tokens = new Map<string, string>();

  const post = async (who: string | null, body: unknown, query = `to=${TO}`) => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/alarms/rules/preview${query ? `?${query}` : ''}`,
      headers: {
        [CSRF_HEADER]: CSRF_VALUE,
        ...(who ? { cookie: `${SESSION_COOKIE}=${tokens.get(who)}` } : {}),
      },
      payload: body as object,
    });
    return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : null) as Body };
  };
  const eng = (body: unknown, query?: string) => post('u-engineer', body, query);

  /** One row per minute from -60 to 10080 for a tag; `over` replaces a minute or removes it (null). */
  async function series(
    device: string,
    key: string,
    base: [number, number, number],
    over: Record<string, Cell> = {},
  ) {
    await pg.query(
      `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
       SELECT TIMESTAMPTZ '${FROM}' + i * INTERVAL '1 minute', t.id,
              COALESCE((o ->> 2)::float8, $3::float8), COALESCE((o ->> 0)::float8, $1::float8),
              COALESCE((o ->> 1)::float8, $2::float8), 6, 6, 0
         FROM generate_series(-60, ${MINUTES}) AS i
         CROSS JOIN LATERAL (SELECT $4::jsonb -> i::text AS o) x
         JOIN tag t ON t.device_id = $5 AND t.key = $6
        WHERE o IS DISTINCT FROM 'null'::jsonb`,
      [base[0], base[1], base[2], JSON.stringify(over), device, key],
    );
  }

  const threshold = (extra: Record<string, unknown> = {}) => ({
    type: 'threshold',
    name: 'Preview',
    priority: 'high',
    tagKey: 'v_an',
    levels: { hi: { setpoint: 250, priority: 'high' } },
    scope: { kind: 'all' },
    ...extra,
  });

  let auditBefore = 0;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn as string);
    pg = new Client({ connectionString: fixture.dsn });
    await pg.connect();
    await pg.query(
      `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    await pg.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled) VALUES
         ('p-a', 's1', 'Feeder A', 'generic', 30, 'tcp1', true),
         ('p-b', 's1', 'Feeder B', 'generic', 31, 'tcp1', true),
         ('p-c', 's1', 'Feeder C', 'generic', 32, 'tcp1', true)`,
    );
    await pg.query(
      `INSERT INTO tag (device_id, key, unit, is_counter) VALUES
         ('p-a', 'v_an', 'V', false), ('p-a', 'v_bn', 'V', false), ('p-a', 'v_cn', 'V', false),
         ('p-a', 'pf_total', '', false), ('p-a', 'pf_total_lead', '', false), ('p-a', 'p_total', 'W', false),
         ('p-b', 'v_an', 'V', false), ('p-b', 'p_total', 'kW', false), ('p-b', 'p_dmd_present', 'kW', false),
         ('p-c', 'v_flap', 'V', false), ('p-c', 'p_dmd_present', 'kW', false), ('mtr-11', 'v_an', 'V', false)`,
    );
    const high: Cell = [258, 262, 260];
    // p-a voltage: runs of 5, 1, 5 (across the border of two parts of a split preview) and (a missing minute splits it) 4 + 4
    // minutes; two minutes just outside the window
    const exc: Record<string, Cell> = {
      ...range(600, 604, high),
      '4420': high,
      ...range(3358, 3362, high),
      ...range(7400, 7403, high),
      '7404': null,
      ...range(7405, 7408, high),
      ...range(-10, -5, high),
      [String(MINUTES)]: high,
    };
    await series('p-a', 'v_an', [229, 231, 230], exc);
    await series('p-a', 'v_bn', [229, 231, 230], { '7404': [229, 231, 230] });
    await series('p-a', 'v_cn', [229, 231, 230]);
    // p-a power factor: run A (3 min, 50 kW), run B (2 min, leading, 50 kW), run C (2 min, 1 kW), one before the window
    const low: Cell = [0.8, 0.9, 0.85];
    await series('p-a', 'pf_total', [0.96, 0.98, 0.97], {
      ...range(1000, 1002, low),
      ...range(2000, 2001, low),
      ...range(3000, 3001, low),
      '-20': low,
      // a sign flip near unity is not a low power factor
      ...range(4000, 4002, [-0.99, 0.99, 0]),
    });
    await series('p-a', 'pf_total_lead', [0, 0, 0], range(2000, 2001, [0, 1, 1]));
    await series('p-a', 'p_total', [40000, 40000, 40000], {
      ...range(1000, 2001, [50000, 50000, 50000]),
      ...range(3000, 3001, [1000, 1000, 1000]),
    });
    // p-b: a 3 minute voltage dip, and demand in kW: 4 min at 95 %, 2 min at 105 % (contiguous), then 3 min at 92 %
    await series('p-b', 'v_an', [229, 231, 230], range(5000, 5002, [200, 205, 202]));
    await series('p-b', 'p_dmd_present', [500, 500, 500], {
      ...range(6000, 6003, [950, 950, 950]),
      ...range(6004, 6005, [1050, 1050, 1050]),
      ...range(8000, 8002, [920, 920, 920]),
    });
    // p-c: a reading that flaps around 250 V every minute: 260 (beyond) and 248 (inside a 5 V deadband), 20 minutes
    const flap: Record<string, Cell> = {};
    for (let i = 0; i < 20; i++)
      flap[String(9000 + i)] = i % 2 === 0 ? [258, 262, 260] : [246, 248, 247];
    await series('p-c', 'v_flap', [229, 231, 230], flap);
    // p-c: an hour at 87 % of the contract demand, between the warning (85 %) and the alarm (90 %)
    await series('p-c', 'p_dmd_present', [500, 500, 500], range(6000, 6059, [870, 870, 870]));
    // the retired meter swings as well: it must never count
    await series('mtr-11', 'v_an', [229, 231, 230], range(600, 604, high));
    await pg.query('ANALYZE sample_1m');

    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      liveUrl: undefined,
      alarmEvalMs: 0,
    });
    const users = app.get(UserRepository);
    const sessions = app.get(SessionRepository);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    for (const role of ROLES as readonly Role[]) {
      const u = await users.create({
        username: `u-${role}`,
        displayName: `u-${role}`,
        role,
        passwordHash: '!',
      });
      const token = randomBytes(32).toString('base64url');
      await sessions.create({
        tokenHash: hashToken(token),
        userId: u.id,
        expiresAt: new Date(Date.now() + 3_600_000),
        ip: null,
        userAgent: null,
      });
      tokens.set(`u-${role}`, token);
    }
    auditBefore = Number((await pg.query('SELECT count(*) FROM app.audit_event')).rows[0].count);
  });

  afterAll(async () => {
    await pg?.end();
    await app?.close();
    await fixture?.drop();
  });

  it('counts the pick-ups of a threshold rule in the 7-day window, retired meters and out-of-window minutes left out', async () => {
    const res = await eng(threshold());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      count: 5,
      perDevice: [{ deviceId: 'p-a', deviceName: 'Feeder A', count: 5 }],
      from: FROM.replace('Z', '.000Z'),
      to: TO.replace('Z', '.000Z'),
      devicesEvaluated: 5,
      estimate: true,
      approximations: expect.any(String),
    });
  });

  it('counts every level on its own and sorts meters by count', async () => {
    const res = await eng(
      threshold({
        levels: { hi: { setpoint: 250, priority: 'high' }, lo: { setpoint: 220, priority: 'low' } },
      }),
    );
    expect(res.body.count).toBe(6);
    expect(res.body.perDevice.map((d: Body) => [d.deviceId, d.count])).toEqual([
      ['p-a', 5],
      ['p-b', 1],
    ]);
    // two levels crossed by the same excursions are two alarms
    const two = await eng(
      threshold({
        levels: {
          hi: { setpoint: 250, priority: 'high' },
          hihi: { setpoint: 255, priority: 'high' },
        },
      }),
    );
    expect(two.body.count).toBe(10);
  });

  it('applies the raise delay (runs shorter than delayOnS do not count) and the scope', async () => {
    expect((await eng(threshold({ delayOnS: 120 }))).body.count).toBe(4);
    const scoped = await eng(threshold({ scope: { kind: 'devices', ids: ['p-b'] } }));
    expect(scoped.body).toMatchObject({ count: 0, perDevice: [], devicesEvaluated: 1 });
    const phases = await eng(threshold({ phaseTagKeys: ['v_an', 'v_bn', 'v_cn'] }));
    expect(phases.body.count).toBe(5);
  });

  it('previews a derived threshold from the per-phase min/max', async () => {
    const doc = {
      type: 'derived_threshold',
      name: 'Unbalance',
      priority: 'medium',
      metric: 'v_unbalance',
      levels: { hi: { setpoint: 2, priority: 'medium' } },
    };
    const res = await eng(doc);
    // a minute with a missing phase is unknown, so the run split by it stays two runs
    expect(res.body).toMatchObject({ count: 5, perDevice: [{ deviceId: 'p-a', count: 5 }] });
    // a derived preview runs in three parts side by side: the run of 5 minutes across the border of two parts is
    // one run, and it is long enough for a raise delay of 4 minutes (each half alone is not)
    expect((await eng({ ...doc, delayOnS: 240 })).body.count).toBe(4);
    expect((await eng({ ...doc, metric: 'i_unbalance' })).body.count).toBe(0);
    expect((await eng({ ...doc, metric: 'i_load_pct_max' })).body).toMatchObject({
      count: 0,
      devicesEvaluated: 5,
    });
  });

  it('previews a minimum power factor: lagging only, and with a minimum load', async () => {
    const doc = (extra: Record<string, unknown>) => ({
      type: 'pf_min',
      name: 'PF',
      priority: 'low',
      min: 0.9,
      ...extra,
    });
    expect((await eng(doc({ lagOnly: true }))).body.count).toBe(2);
    expect((await eng(doc({ lagOnly: false }))).body.count).toBe(3);
    const loaded = await eng(doc({ lagOnly: true, minLoadKw: 10 }));
    expect(loaded.body).toMatchObject({ count: 1, perDevice: [{ deviceId: 'p-a', count: 1 }] });
  });

  describe('demand', () => {
    const demand = (extra: Record<string, unknown> = {}) => ({
      type: 'demand_mdi',
      name: 'Demand',
      priority: 'medium',
      source: { mode: 'meter', deviceId: 'p-b' },
      ...extra,
    });

    it('needs the contract MDI of the site', async () => {
      const res = await eng(demand());
      expect(res.status).toBe(422);
      expect(JSON.stringify(res.body)).toContain('Set the sanctioned load in Setup');
    });

    it('with two connections names the site setting, which has no bill page field', async () => {
      const billing = app.get(BillingService);
      await (
        await billing.createConnection('s1', { name: 'Second bill', billingDay: null }, null)
      ).show();
      const second = (await billing.get('s1')).connections.find((c) => c.name === 'Second bill')!;
      const res = await eng(demand());
      await (await billing.deleteConnection('s1', second.id, String(second.revision))).show();
      expect(res.status).toBe(422);
      expect(JSON.stringify(res.body)).toContain(
        'Set the contract maximum demand in Setup › Limits and targets',
      );
    });

    it('counts warn and high pick-ups of the pinned meter as a share of the MDI', async () => {
      // the value exists only as the sanctioned load: the preview must read it
      const billing = app.get(BillingService);
      const [connection] = (await billing.get('s1')).connections;
      await billing.addLoad(
        's1',
        connection!.id,
        { revision: connection!.revision, startDate: null, kw: 1000 },
        null,
      );
      const res = await eng(demand({ highPct: 100 }));
      expect(res.body).toMatchObject({
        count: 3,
        perDevice: [{ deviceId: 'p-b', deviceName: 'Feeder B', count: 3 }],
        devicesEvaluated: 1,
      });
      expect((await eng(demand())).body.count).toBe(2); // no own value: warning 85 %, alarm 90 %
      expect((await eng(demand({ highPct: 100, delayOnS: 240 }))).body.count).toBe(1);
    });

    it('counts the warning of a rule without its own percentages, as the engine raises it', async () => {
      await app.get(SettingsRepository).put('s1', SETTING_CONTRACT_MDI_KW, { v: 1000 });
      const res = await eng(demand({ source: { mode: 'meter', deviceId: 'p-c' } }));
      expect(res.body.perDevice).toEqual([{ deviceId: 'p-c', deviceName: 'Feeder C', count: 1 }]);
    });

    it('refuses a demand rule with no meter to read, and a pin that is retired', async () => {
      const none = await eng({ ...demand(), source: { mode: 'sum' } });
      expect(none.status).toBe(422);
      expect((await eng(demand({ source: { mode: 'meter', deviceId: 'mtr-11' } }))).status).toBe(
        400,
      );
    });
  });

  describe('hysteresis and estimate', () => {
    const flap = (extra: Record<string, unknown> = {}) =>
      threshold({
        tagKey: 'v_flap',
        scope: { kind: 'devices', ids: ['p-c'] },
        ...extra,
      });

    it('marks the answer as an estimate', async () => {
      const res = await eng(threshold());
      expect(res.body.estimate).toBe(true);
      expect(typeof res.body.approximations).toBe('string');
      expect(res.body.approximations.length).toBeGreaterThan(10);
    });

    it('counts a signal that crosses the setpoint again and again inside the deadband once', async () => {
      // without a deadband each of the 10 minutes beyond 250 V is its own alarm
      expect((await eng(flap())).body.count).toBe(10);
      // with a 5 V deadband 248 V still holds the alarm
      expect((await eng(flap({ deadband: { abs: 5 } }))).body.count).toBe(1);
      expect((await eng(flap({ deadband: { pct: 2 } }))).body.count).toBe(1);
      // a narrow deadband (1 V) lets 248 V clear it again
      expect((await eng(flap({ deadband: { abs: 1 } }))).body.count).toBe(10);
    });

    it('joins alarms that are less than delayOffS apart', async () => {
      expect((await eng(flap({ delayOffS: 60 }))).body.count).toBe(10); // a gap of 60 s is not shorter
      expect((await eng(flap({ delayOffS: 61 }))).body.count).toBe(1);
      expect((await eng(flap({ delayOffS: 3600 }))).body.count).toBe(1);
    });

    it('needs the raise delay of consecutive violating minutes, not of a region', async () => {
      // the region is 20 minutes long with a deadband, but never 2 violating minutes in a row
      expect((await eng(flap({ deadband: { abs: 5 }, delayOnS: 120 }))).body.count).toBe(0);
    });

    it('uses the engine deadband for the power factor and ignores a sign flip near unity', async () => {
      const doc = { type: 'pf_min', name: 'PF', priority: 'low', min: 0.9, lagOnly: false };
      // runs A (3 minutes), B (2) and C (2) are far from each other: 3 alarms, the flip at 4000 is none
      expect((await eng(doc)).body.count).toBe(3);
    });

    it('reads tagKey only when no phase tag has a reading', async () => {
      // v_bn has a reading in every minute, so the v_an excursions are not read
      const phased = threshold({
        scope: { kind: 'devices', ids: ['p-a'] },
        phaseTagKeys: ['v_bn'],
      });
      expect((await eng(phased)).body.count).toBe(0);
      expect((await eng(threshold({ scope: { kind: 'devices', ids: ['p-a'] } }))).body.count).toBe(
        5,
      );
    });
  });

  describe('load safety', () => {
    const derived = {
      type: 'derived_threshold',
      name: 'Unbalance',
      priority: 'medium',
      metric: 'v_unbalance',
      levels: { hi: { setpoint: 2, priority: 'medium' } },
    };
    const raw = (body: unknown) =>
      app.inject({
        method: 'POST',
        url: `/api/v1/alarms/rules/preview?to=${TO}`,
        headers: {
          [CSRF_HEADER]: CSRF_VALUE,
          cookie: `${SESSION_COOKIE}=${tokens.get('u-engineer')}`,
        },
        payload: body as object,
      });

    it('lets one preview run at a time: the second gets 429 with Retry-After', async () => {
      const [a, b] = await Promise.all([raw(derived), raw(derived)]);
      expect([a.statusCode, b.statusCode].sort()).toEqual([200, 429]);
      const busy = a.statusCode === 429 ? a : b;
      expect(busy.headers['retry-after']).toBe('5');
      expect(JSON.parse(busy.body).message).toContain('Another rule preview');
      // the slot is free again afterwards
      expect((await raw(derived)).statusCode).toBe(200);
    });

    it('answers a statement over its limit with a clean 503 and frees the slot', async () => {
      const svc = app.get(PreviewDb);
      svc.timeoutMs = 1;
      try {
        const res = await raw(derived);
        expect(res.statusCode).toBe(503);
        expect(JSON.parse(res.body).message).toContain('took too long');
      } finally {
        svc.timeoutMs = 8000;
      }
      expect((await raw(derived)).statusCode).toBe(200);
    });

    it('stops the query and frees the slot when the client disconnects', async () => {
      await app.listen(0, '127.0.0.1');
      const url = new URL(await app.getUrl());
      const original = PreviewJob.prototype.run;
      // every statement of the preview is a 30 s sleep: the real abort and termination path runs around it
      const slow = jest.spyOn(PreviewJob.prototype, 'run').mockImplementation(function (
        this: PreviewJob,
      ) {
        return original.call(this, { sql: SLEEP, values: [] });
      });
      const active = async () =>
        Number(
          (
            await pg.query(
              `SELECT count(*) FROM pg_stat_activity WHERE state = 'active' AND query LIKE '%pg_sleep(30)%' AND pid <> pg_backend_pid()`,
            )
          ).rows[0].count,
        );
      const until = async (want: (n: number) => boolean) => {
        for (let i = 0; i < 50; i++) {
          if (want(await active())) return true;
          await new Promise((r) => setTimeout(r, 100));
        }
        return false;
      };
      const req = http.request({
        host: url.hostname,
        port: url.port,
        path: `/api/v1/alarms/rules/preview?to=${TO}`,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [CSRF_HEADER]: CSRF_VALUE,
          cookie: `${SESSION_COOKIE}=${tokens.get('u-engineer')}`,
        },
      });
      req.on('error', () => undefined);
      req.end(JSON.stringify(derived));
      try {
        expect(await until((n) => n > 0)).toBe(true); // the slow statement is running on the server
        req.destroy(); // the client leaves
        expect(await until((n) => n === 0)).toBe(true); // the backend was terminated
      } finally {
        slow.mockRestore();
      }
      // the slot is free: the next preview is not a 429
      expect((await raw(derived)).statusCode).toBe(200);
    });

    it('keeps /health answering while a preview runs', async () => {
      const preview = raw(derived);
      const t0 = Date.now();
      const health = await app.inject({ method: 'GET', url: '/api/v1/health' });
      expect(health.statusCode).toBe(200);
      expect(JSON.parse(health.body).db).toBe('up');
      expect(Date.now() - t0).toBeLessThan(2000);
      expect((await preview).statusCode).toBe(200);
    });
  });

  it('answers 422 for every rule type that cannot be previewed', async () => {
    const docs = [
      { type: 'stale', name: 'S', priority: 'low', tagKey: 'p_total', maxAgeS: 60 },
      {
        type: 'rate_of_change',
        name: 'R',
        priority: 'low',
        tagKey: 'p_total',
        delta: 5,
        windowS: 60,
        direction: 'both',
      },
      { type: 'comm_loss', name: 'C', priority: 'low' },
      { type: 'data_health', name: 'D', priority: 'low', minPct: 90 },
      { type: 'counter_reset', name: 'K', priority: 'low' },
    ];
    for (const d of docs) {
      const res = await eng(d);
      expect({ type: d.type, status: res.status }).toEqual({ type: d.type, status: 422 });
      expect(JSON.stringify(res.body)).toContain(UNSUPPORTED);
    }
  });

  it('is for engineers: a viewer and an operator get 403, no session 401', async () => {
    expect((await post('u-viewer', threshold())).status).toBe(403);
    expect((await post('u-operator', threshold())).status).toBe(403);
    expect((await post(null, threshold())).status).toBe(401);
    expect((await post('u-admin', threshold())).status).toBe(200);
  });

  it('validates the body, the scope and the window', async () => {
    expect((await eng({ kind: 'voltage_ln', params: {} })).status).toBe(400); // a W5 body is not a rule document
    expect((await eng({ ...threshold(), levels: {} })).status).toBe(400);
    expect((await eng(threshold(), 'to=yesterday')).status).toBe(400);
    expect((await eng(threshold({ scope: { kind: 'node', id: 'nope' } }))).status).toBe(422);
    expect((await eng(threshold({ scope: { kind: 'devices', ids: ['nope'] } }))).status).toBe(422);
  });

  it('defaults the window to the last 7 days up to now', async () => {
    const res = await eng(threshold(), '');
    expect(res.status).toBe(200);
    expect(Date.parse(res.body.to) - Date.parse(res.body.from)).toBe(7 * 86_400_000);
    expect(Math.abs(Date.now() - Date.parse(res.body.to))).toBeLessThan(60_000);
    expect(res.body.count).toBe(0); // the fixture history is from 2025
  });

  it('is read-only: it writes no audit entry', async () => {
    expect((await eng(threshold())).status).toBe(200);
    const n = Number((await pg.query('SELECT count(*) FROM app.audit_event')).rows[0].count);
    expect(n).toBe(auditBefore);
  });
});
