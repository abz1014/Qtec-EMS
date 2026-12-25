import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, ROLES, Role, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { AuditRepository, SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';
import { setRates, type Send } from './tariff-save';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
const TARIFF = {
  schemaVersion: 1,
  currency: 'PKR',
  peakWindows: [{ startHour: 18, endHour: 22 }],
  peakRatePerKwh: 41,
  offPeakRatePerKwh: 32,
  mdiRatePerKw: 1250,
  fixedChargePerMonth: 150000,
};
// One PKT day: 2026-11-10 00:00 +05:00 = 2026-11-09T19:00Z. 60 kWh every hour, a 500 kW demand peak.
const FROM = '2026-11-10T00:00:00+05:00';
const TO = '2026-11-11T00:00:00+05:00';
const q = (extra = '') =>
  `/cost?from=${encodeURIComponent(FROM)}&to=${encodeURIComponent(TO)}${extra}`;

const node = (
  id: string,
  parentId: string | null,
  kind: string,
  extra: Record<string, unknown> = {},
) => ({
  id,
  parentId,
  kind,
  name: `Name ${id}`,
  ...extra,
});

describe('cost e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  const tokens = new Map<string, string>();

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(
        `SELECT alter_job(job_id, scheduled => false)
           FROM timescaledb_information.jobs WHERE job_id >= 1000`,
      );
      await c.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled) VALUES
           ('c-main', 's1', 'Cost main', 'generic', 60, 'tcp1', true),
           ('c-a', 's1', 'Cost area', 'generic', 61, 'tcp1', true),
           ('c-gap', 's1', 'Cost gap', 'generic', 62, 'tcp1', true)`,
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES
           ('c-main', 'e_act_del', 'Wh', true),
           ('c-main', 'p_dmd_present', 'kW', false),
           ('c-gap', 'e_act_del', 'Wh', true)`,
      );
      // c-gap reports only the first 20 hours of the day (00:00 to 20:00), so the day is partly reported
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT TIMESTAMPTZ '2026-11-09T19:00:00Z' + i * INTERVAL '1 minute', t.id, 1000000 + 1000 * i, 0
           FROM generate_series(0, 1200) AS i
           CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'c-gap' AND key = 'e_act_del') t`,
      );
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT TIMESTAMPTZ '2026-11-09T19:00:00Z' + i * INTERVAL '1 minute', t.id, 1000000 + 1000 * i, 0
           FROM generate_series(0, 1440) AS i
           CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'c-main' AND key = 'e_act_del') t`,
      );
      await c.query(
        `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
         SELECT TIMESTAMPTZ '2026-11-09T19:00:00Z' + i * INTERVAL '1 minute', t.id,
                100, 100, CASE WHEN i = 1100 THEN 500 ELSE 120 END, 6, 6, 0
           FROM generate_series(0, 1439) AS i
           CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'c-main' AND key = 'p_dmd_present') t`,
      );
      await c.query(
        `SELECT ems_compute_energy('2026-11-09T00:00:00Z'::timestamptz, '2026-11-12T00:00:00Z'::timestamptz)`,
      );
      for (const cagg of ['energy_1h', 'energy_1d']) {
        await c.query(
          `CALL refresh_continuous_aggregate('${cagg}', '2026-11-01T00:00:00Z'::timestamptz, '2026-11-20T00:00:00Z'::timestamptz)`,
        );
      }
    } finally {
      await c.end();
    }
    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      liveUrl: undefined,
      weatherEnabled: false,
    });
    const users = app.get(UserRepository);
    const sessions = app.get(SessionRepository);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    for (const role of ROLES) {
      const u = await users.create({
        username: `u-${role}`,
        displayName: role,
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
      tokens.set(role, token);
    }
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  const call = async (
    who: Role | null,
    method: 'GET' | 'PUT' | 'POST',
    url: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...CSRF,
        ...extraHeaders,
        ...(who ? { cookie: `${SESSION_COOKIE}=${tokens.get(who)}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : null) as any };
  };

  it('requires a session', async () => {
    expect((await call(null, 'GET', q())).status).toBe(401);
    expect((await call(null, 'GET', '/cost/tariff')).status).toBe(401);
    expect((await call(null, 'PUT', '/cost/tariff', TARIFF)).status).toBe(401);
  });

  it('default: empty tariff, cost is configured false with no amounts', async () => {
    const t = await call('viewer', 'GET', '/cost/tariff');
    expect(t.status).toBe(200);
    expect(t.body).toMatchObject({
      peakRatePerKwh: null,
      offPeakRatePerKwh: null,
      peakWindows: [],
    });
    const r = await call('viewer', 'GET', q());
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      configured: false,
      currency: 'PKR',
      offpeakKwh: null,
      peakKwh: null,
      mdiPeakKw: null,
      totals: { offpeak: null, peak: null, mdi: null, fixed: null, total: null },
      buckets: [],
    });
  });

  it('query validation: from/to required, bad grain is 400', async () => {
    expect((await call('viewer', 'GET', '/cost')).status).toBe(400);
    expect((await call('viewer', 'GET', `${q()}&grain=week`)).status).toBe(400);
  });

  const admin: Send = (method, url, body) => call('admin', method, url, body);

  it('role matrix: only an admin may save rates; the one-step save is closed (answers 148, 153)', async () => {
    for (const role of ['viewer', 'operator'] as const) {
      expect((await call(role, 'PUT', '/cost/tariff', TARIFF)).status).toBe(403);
    }
    for (const role of ['engineer', 'admin'] as const) {
      const old = await call(role, 'PUT', '/cost/tariff', TARIFF);
      expect(old.status).toBe(410);
      expect(old.body.message).toMatch(/reload/i);
    }
    for (const role of ['viewer', 'operator', 'engineer'] as const) {
      expect((await call(role, 'POST', '/cost/tariff/versions', { tariff: TARIFF })).status).toBe(
        403,
      );
      expect(
        (await call(role, 'POST', '/cost/tariff/versions/preview', { action: 'create' })).status,
      ).toBe(403);
    }
    expect((await call('viewer', 'GET', '/cost/tariff/versions')).body.versions).toEqual([]);
    await setRates(admin, TARIFF);
  });

  it('overlapping peak windows and out-of-range rates are 400', async () => {
    const add = (tariff: unknown) =>
      call('admin', 'POST', '/cost/tariff/versions', { effectiveFrom: '2030-01-01', tariff });
    const overlap = await add({
      ...TARIFF,
      peakWindows: [
        { startHour: 18, endHour: 22 },
        { startHour: 20, endHour: 23 },
      ],
    });
    expect(overlap.status).toBe(400);
    expect(JSON.stringify(overlap.body)).toMatch(/overlap/);
    expect((await add({ ...TARIFF, offPeakRatePerKwh: -1 })).status).toBe(400);
    expect((await add({ ...TARIFF, currency: 'USD' })).status).toBe(400);
  });

  it('the writes are audited and the rates are read back', async () => {
    await setRates(admin, { ...TARIFF, offPeakRatePerKwh: 33 });
    await setRates(admin, TARIFF);
    const audit = await app.get(AuditRepository).list({ limit: 50 });
    expect(audit.filter((a) => a.action === 'tariff_version_create')).toHaveLength(1);
    expect(audit.filter((a) => a.action === 'tariff_version_update')).toHaveLength(2);
    for (const role of ROLES) {
      expect((await call(role, 'GET', '/cost/tariff')).body).toEqual(TARIFF);
    }
  });

  describe('with the hierarchy', () => {
    beforeAll(async () => {
      const put = await call(
        'admin',
        'PUT',
        '/hierarchy',
        {
          siteId: 's1',
          nodes: [
            node('plant', null, 'site'),
            node('main', 'plant', 'meter', { deviceId: 'c-main', isTotal: true }),
            node('area-1', 'plant', 'area'),
            node('m-a', 'area-1', 'meter', { deviceId: 'c-a' }),
            node('m-old', 'area-1', 'meter', { deviceId: 'mtr-11' }), // disabled -> retired
            node('m-gap', 'area-1', 'meter', { deviceId: 'c-gap' }),
          ],
        },
        { 'if-match': '0' },
      );
      expect(put.status).toBe(200);
    });

    it('empty selection is the site total meter: TOU split, MDI on the demand peak, fixed charge', async () => {
      const r = await call('viewer', 'GET', q());
      expect(r.status).toBe(200);
      expect(r.body.configured).toBe(true);
      expect(r.body.peakKwh).toBeCloseTo(240, 1);
      expect(r.body.offpeakKwh).toBeCloseTo(1200, 1);
      expect(r.body.mdiPeakKw).toBe(500);
      expect(r.body.totals.peak).toBeCloseTo(240 * 41, 0);
      expect(r.body.totals.offpeak).toBeCloseTo(1200 * 32, 0);
      // one day of a 30 day month
      expect(r.body.totals.mdi).toBeCloseTo((500 * 1250) / 30, 1);
      expect(r.body.totals.fixed).toBeCloseTo(150000 / 30, 1);
      expect(r.body.totals.total).toBeCloseTo(
        r.body.totals.offpeak + r.body.totals.peak + r.body.totals.mdi + r.body.totals.fixed,
        1,
      );
      expect(r.body.buckets).toEqual([]);
    });

    it('day grain gives one bucket equal to the total', async () => {
      const r = await call('viewer', 'GET', `${q()}&grain=day`);
      expect(r.status).toBe(200);
      expect(r.body.buckets).toHaveLength(1);
      expect(r.body.buckets[0].ts).toBe(FROM);
      expect(r.body.buckets[0].total).toBeCloseTo(r.body.totals.total, 1);
    });

    it('ancestor and descendant are not summed; retired meters are not counted', async () => {
      const both = await call('viewer', 'GET', q('&nodeIds=plant,main'));
      const site = await call('viewer', 'GET', q());
      expect(both.body.totals.total).toBe(site.body.totals.total);
      expect(both.body.warnings.join(' ')).toMatch(/not added again/);
      const old = await call('viewer', 'GET', q('&nodeIds=m-old'));
      expect(old.status).toBe(200);
      // a retired meter chosen alone shows its own cost (owner 2026-12-08), with a warning; the seeded mtr-11 has no
      // e_act_del tag, so there is no energy to price
      expect(old.body.offpeakKwh).toBeNull();
      expect(old.body.warnings.join(' ')).toMatch(/meter mtr-11 is retired; showing its own cost/);
      expect(old.body.warnings.join(' ')).not.toMatch(/no active meter/);
      // never counted in a sum: with another meter it adds nothing, and the response says it was left out
      const main = await call('viewer', 'GET', q('&nodeIds=m-gap'));
      const mixed = await call('viewer', 'GET', q('&nodeIds=m-gap,m-old'));
      expect(mixed.body.totals.total).toBe(main.body.totals.total);
      expect(mixed.body.warnings.join(' ')).toMatch(/meter mtr-11 is retired and was not counted/);
      expect(mixed.body.warnings.join(' ')).not.toMatch(/showing its own cost/);
      expect(main.body.warnings.join(' ')).not.toMatch(/retired/);
      // nor under a node: the area holding it is priced without it
      const area = await call('viewer', 'GET', q('&nodeIds=area-1'));
      expect(area.body.warnings.join(' ')).not.toMatch(/mtr-11/);
    });

    it('a day with 20 of 24 hours reported is partial; a full day is not (C4)', async () => {
      const gap = await call('viewer', 'GET', q('&nodeIds=m-gap&grain=day'));
      expect(gap.status).toBe(200);
      expect(gap.body.buckets).toHaveLength(1);
      expect(gap.body.buckets[0].partial).toBe(true);
      expect(gap.body.buckets[0].total).not.toBeNull();
      const full = await call('viewer', 'GET', q('&nodeIds=main&grain=day'));
      expect(full.body.buckets[0].partial).toBe(false);
    });

    it('a day in progress is not partial for hours still to come; a past-hour gap is (C4)', async () => {
      // the c-gap meter reports hours 0..19 of the day. "now" is 20:30, so hours 0..19 are over and 20 is in progress.
      const from = '2026-11-10T00:00:00+05:00';
      const to = '2026-11-11T00:00:00+05:00';
      const url = `/cost?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&nodeIds=m-gap&grain=day`;
      jest.useFakeTimers({
        now: Date.parse('2026-11-10T20:30:00+05:00'),
        doNotFake: [
          'nextTick',
          'setImmediate',
          'setTimeout',
          'setInterval',
          'clearTimeout',
          'clearInterval',
          'queueMicrotask',
        ],
      });
      try {
        const noGap = await call('viewer', 'GET', url);
        expect(noGap.body.buckets[0].partial).toBe(false);
        jest.setSystemTime(Date.parse('2026-11-10T23:30:00+05:00'));
        const gap = await call('viewer', 'GET', url);
        expect(gap.body.buckets[0].partial).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });

    it('a live Total beside a meter it measures is not added to it (X3.Q)', async () => {
      const main = await call('viewer', 'GET', q('&nodeIds=main'));
      const both = await call('viewer', 'GET', q('&nodeIds=main,m-a'));
      expect(both.status).toBe(200);
      expect(both.body.totals.total).toBe(main.body.totals.total);
      expect(both.body.peakKwh).toBeCloseTo(main.body.peakKwh, 6);
      expect(both.body.warnings.join(' ')).toMatch(/not added again/);
      const flipped = await call('viewer', 'GET', q('&nodeIds=m-a,main'));
      expect(flipped.body.totals.total).toBe(main.body.totals.total);
    });

    it('unknown node is 404', async () => {
      expect((await call('viewer', 'GET', q('&nodeIds=nope'))).status).toBe(404);
    });

    it('a rate that is not set gives a null component and a warning', async () => {
      await setRates(admin, { ...TARIFF, mdiRatePerKw: null });
      const r = await call('viewer', 'GET', q());
      expect(r.body.configured).toBe(true);
      expect(r.body.totals.mdi).toBeNull();
      expect(r.body.totals.fixed).toBeGreaterThan(0);
      expect(r.body.warnings.join(' ')).toMatch(/MDI rate is not set/);
    });
  });
});
