import { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  CSRF_HEADER,
  CSRF_VALUE,
  SETTING_CONTRACT_MDI_KW,
  type UtilityBillingResponse,
} from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { SettingsRepository } from '../src/app-db/app.repositories';
import { runCli } from '../src/cli/run';
import { ReportPortsService } from '../src/reports/report-ports.service';
import { Fixture, createFixture } from './db-fixture';

/** Contract maximum demand and sanctioned load are one figure (N-4, F-4): every writer and reader, PostgreSQL. */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const BILL = '/billing/sites/s1';

describe('contract MDI is the sanctioned load e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let db: Client;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    // every session from here on is the API role, as installed
    const name = new globalThis.URL(fixture.dsn).pathname.slice(1);
    await db.query(`ALTER DATABASE ${name} SET role TO 'ems_app_rw'`);
    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'off',
      liveUrl: undefined,
      weatherEnabled: false,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    await db?.end();
    await fixture?.drop();
  });

  const call = async (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, body?: unknown) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        [CSRF_HEADER]: CSRF_VALUE,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : null) as any };
  };
  const main = async () =>
    ((await call('GET', BILL)).body as UtilityBillingResponse).connections[0]!;
  const addLoad = async (startDate: string | null, kw: number) => {
    const c = await main();
    const r = await call('POST', `${BILL}/connections/${c.id}/sanctioned-loads`, {
      revision: c.revision,
      startDate,
      kw,
    });
    expect(r.status).toBe(201);
  };
  const clearLoads = () => db.query('DELETE FROM app.sanctioned_load');
  const loads = async () =>
    (await main()).sanctionedLoads.map(({ startDate, kw }) => [startDate, kw]);
  const putMdi = (contractMdiKw: number | null, more: object = {}) =>
    call('PUT', '/settings/site/s1', { contractMdiKw, ...more });
  /** The settings route (web screens), the reports and the repository the alarms read. */
  const everyReader = async () => {
    const stored = await app.get(SettingsRepository).get('s1', SETTING_CONTRACT_MDI_KW);
    return [
      (await call('GET', '/settings/site/s1')).body.contractMdiKw,
      (await app.get(ReportPortsService).siteSettings('s1', new AbortController().signal))
        .contractMdiKw,
      (stored?.value as { v: number | null } | undefined)?.v ?? null,
    ];
  };

  beforeEach(clearLoads);

  it('every reader gets the sanctioned load in force today', async () => {
    expect(await everyReader()).toEqual([null, null, null]);
    await addLoad(null, 800);
    expect(await everyReader()).toEqual([800, 800, 800]);
    await addLoad('2020-01-01', 900);
    await addLoad('2099-01-01', 2000);
    expect(await everyReader()).toEqual([900, 900, 900]);
    await clearLoads();
    await addLoad('2099-01-01', 2000);
    expect(await everyReader()).toEqual([null, null, null]);
  });

  it('a saved contract MDI writes the load while there is at most one value from the beginning', async () => {
    const before = (await main()).revision;
    expect((await putMdi(700)).body.contractMdiKw).toBe(700);
    expect(await loads()).toEqual([[null, 700]]);
    expect((await main()).revision).toBe(before + 1);
    await putMdi(750);
    expect(await loads()).toEqual([[null, 750]]);
    await putMdi(750);
    expect((await main()).revision).toBe(before + 2);
    expect((await putMdi(null)).body.contractMdiKw).toBeNull();
    expect(await loads()).toEqual([]);
  });

  it('never rewrites dated values: 409, and nothing else in the request is saved', async () => {
    await addLoad(null, 800);
    await addLoad('2020-01-01', 900);
    const r = await putMdi(1000, { emissionFactorKgPerKwh: 0.7 });
    expect(r.status).toBe(409);
    expect(r.body.message).toContain('Utility connection (bill)');
    expect((await putMdi(null)).status).toBe(409);
    expect((await call('GET', '/settings/site/s1')).body.emissionFactorKgPerKwh).toBeNull();
    expect(await loads()).toEqual([
      [null, 800],
      ['2020-01-01', 900],
    ]);
    // the value already in force is not a change
    expect((await putMdi(900)).status).toBe(200);
  });

  it('a refused or failed save stores no value of the request, the guard tolerance included', async () => {
    await addLoad(null, 800);
    await addLoad('2020-01-01', 900);
    const limits = async () =>
      (
        await db.query(
          'SELECT device_id, effective_from::text AS f, tolerance::text AS t FROM energy_guard_limit ORDER BY 1, 2',
        )
      ).rows;
    const audits = async () =>
      (await db.query(`SELECT 1 FROM app.audit_event WHERE action = 'settings_update'`)).rowCount;
    const [rows, audited] = [await limits(), await audits()];
    const tolerance = { energyGuardTolerance: 9, energyGuardToleranceWas: null };
    expect((await putMdi(1000, tolerance)).status).toBe(409);
    // a database error on a value stored after the tolerance
    await db.query(
      `ALTER TABLE app.site_setting ADD CONSTRAINT boom CHECK (key <> 'power_factor_alarm_min') NOT VALID`,
    );
    try {
      const failed = await call('PUT', '/settings/site/s1', { ...tolerance, pfAlarmMin: 0.9 });
      expect(failed.status).toBeGreaterThanOrEqual(500);
    } finally {
      await db.query('ALTER TABLE app.site_setting DROP CONSTRAINT boom');
    }
    expect((await call('GET', '/settings/site/s1')).body.energyGuardTolerance).toBeNull();
    expect(await limits()).toEqual(rows);
    expect(await audits()).toBe(audited);
  });

  it('the settings command writes and respects the same figure', async () => {
    const out: string[] = [];
    const io = {
      out: (l: string) => void out.push(l),
      err: (l: string) => void out.push(l),
    } as unknown as Parameters<typeof runCli>[2];
    const set = (kw: string) =>
      runCli(
        ['settings', 'set', '--site', 's1', '--contract-mdi', kw],
        { ...process.env, DATABASE_URL: fixture.dsn },
        io,
      );
    expect(await set('650')).toBe(0);
    expect(await loads()).toEqual([[null, 650]]);
    const audit = await db.query(
      `SELECT actor_name, detail FROM app.audit_event WHERE action = 'settings_update'
        ORDER BY id DESC LIMIT 1`,
    );
    expect(audit.rows[0].actor_name).toMatch(/^cli:/);
    expect(audit.rows[0].detail).toEqual({
      contractMdiKw: 650,
      previous: { contractMdiKw: null },
      via: 'cli',
    });
    const by = await db.query('SELECT updated_by FROM app.sanctioned_load');
    expect(by.rows[0].updated_by).toMatch(/^cli:/);
    expect(await set('10000001')).toBe(2);
    expect(await loads()).toEqual([[null, 650]]);
    await addLoad('2020-01-01', 900);
    expect(await set('1000')).not.toBe(0);
    expect(out.join('\n')).toContain('dated values');
  });

  it('a load starts at 00:00 site time on its start date, not a second earlier', async () => {
    await addLoad(null, 750);
    await addLoad('2027-03-01', 900);
    const at = async (instant: string) => {
      const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.parse(instant));
      try {
        return [...(await everyReader()), (await main()).sanctionedLoadKw];
      } finally {
        clock.mockRestore();
      }
    };
    expect(await at('2027-02-28T23:59:59+05:00')).toEqual([750, 750, 750, 750]);
    expect(await at('2027-03-01T00:00:00+05:00')).toEqual([900, 900, 900, 900]);
  });

  it('a saved contract MDI waits for the lock of the site, as the page does', async () => {
    await db.query('BEGIN');
    await db.query(`SELECT pg_advisory_xact_lock(hashtextextended('utility_billing:' || $1, 0))`, [
      's1',
    ]);
    let done = false;
    const saving = app
      .get(SettingsRepository)
      .put('s1', SETTING_CONTRACT_MDI_KW, { v: 500 })
      .then(() => (done = true));
    try {
      await new Promise((r) => setTimeout(r, 700));
      expect(done).toBe(false);
    } finally {
      await db.query('COMMIT');
    }
    await saving;
    expect(await loads()).toEqual([[null, 500]]);
  });

  it('warns of saved bills shorter than 20 and longer than 40 days, with dates as on the page', async () => {
    const c = await main();
    for (const date of ['2026-10-05', '2026-10-15', '2026-12-25']) {
      await call('POST', `${BILL}/connections/${c.id}/bill-dates`, { date });
    }
    const { warnings } = (await call('GET', BILL)).body as UtilityBillingResponse;
    expect(warnings).toContain(
      '"Utility connection": the bill from 5 October 2026 to 14 October 2026 is 10 days long. ' +
        'Check whether a bill date is wrong.',
    );
    expect(warnings).toContain(
      '"Utility connection": the bill from 15 October 2026 to 24 December 2026 is 71 days long. ' +
        'Check whether a bill date is missing.',
    );
  });

  it('with two connections the settings keep the figure that was in force, until one is left', async () => {
    await addLoad(null, 800);
    const added = await call('POST', `${BILL}/connections`, { name: 'Second feed' });
    expect(added.status).toBe(201);
    expect(await everyReader()).toEqual([800, 800, 800]);
    await clearLoads();
    await addLoad(null, 300);
    expect(await everyReader()).toEqual([800, 800, 800]);
    await putMdi(1100);
    expect(await everyReader()).toEqual([1100, 1100, 1100]);
    expect(await loads()).toEqual([[null, 300]]);
    const second = (added.body as UtilityBillingResponse).connections[1]!;
    await call('DELETE', `${BILL}/connections/${second.id}?revision=${second.revision}`);
    expect(await everyReader()).toEqual([300, 300, 300]);
  });
});
