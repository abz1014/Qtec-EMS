import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, ROLES, Role, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import type { AuthedRequest } from '../src/auth/auth.guard';
import { hashToken } from '../src/auth/auth.service';
import type { HierarchyService } from '../src/hierarchy/hierarchy.service';
import { KpiService } from '../src/settings/kpi.service';
import { Fixture, createFixture } from './db-fixture';
import { ReportsCtx, reportsEngines } from './reports-engines';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
const MIN = 60_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

const NOV = '2026-11-01T00:00:00+05:00';
const DEC = '2026-12-01T00:00:00+05:00';
const entry = (over: Record<string, unknown> = {}) => ({
  id: 'production',
  name: 'Production',
  unit: 'units',
  periodGrain: 'month',
  periodStart: NOV,
  value: 1200,
  ...over,
});

/** B5.7a: GET/PUT /kpi-denominators over HTTP (PostgreSQL; the API serves PostgreSQL only). */
describe('KPI inputs API on PostgreSQL (B5.7a)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let pg: Client;
  const tokens = new Map<string, string>();

  const call = async (who: string, method: 'GET' | 'PUT', url: string, payload?: unknown) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { ...CSRF, cookie: `${SESSION_COOKIE}=${tokens.get(who)}` },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : null) as Body };
  };
  const put = (who: string, b: unknown) => call(who, 'PUT', '/kpi-denominators', b);
  const list = (who = 'u-viewer') => call(who, 'GET', '/kpi-denominators');
  const audits = async () =>
    (
      await pg.query(
        `SELECT actor_name, target_type, detail FROM app.audit_event WHERE action = 'kpi_denominator_update' ORDER BY id`,
      )
    ).rows;
  const clear = async () => {
    await pg.query('DELETE FROM app.kpi_denominator');
    await pg.query(`DELETE FROM app.audit_event WHERE action = 'kpi_denominator_update'`);
  };

  beforeAll(async () => {
    fixture = await createFixture(adminDsn as string);
    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      liveUrl: undefined,
      sessionIdleMs: 120 * MIN,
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
        expiresAt: new Date(Date.now() + 24 * 60 * MIN),
        ip: null,
        userAgent: null,
      });
      tokens.set(`u-${role}`, token);
    }
    pg = new Client({ connectionString: fixture.dsn });
    await pg.connect();
  });

  afterEach(clear);

  afterAll(async () => {
    await pg?.end();
    await app?.close();
    await fixture?.drop();
  });

  it('every role reads; operator and viewer get 403 on PUT, engineer and admin may write', async () => {
    for (const who of ['u-viewer', 'u-operator', 'u-engineer', 'u-admin']) {
      expect((await list(who)).status).toBe(200);
    }
    for (const who of ['u-viewer', 'u-operator']) {
      const r = await put(who, { entries: [entry()] });
      expect(r.status).toBe(403);
    }
    expect((await list()).body.entries).toEqual([]);
    expect((await put('u-engineer', { entries: [entry()] })).status).toBe(200);
    expect((await put('u-admin', { entries: [entry({ periodStart: DEC })] })).status).toBe(200);
  });

  it('a value of 0 or less, or not a number, is 400 and nothing is stored', async () => {
    for (const value of [0, -1, '12', null, Number.MAX_SAFE_INTEGER * 1e6]) {
      const r = await put('u-engineer', { entries: [entry({ value })] });
      expect(r.status).toBe(400);
    }
    expect((await list()).body.entries).toEqual([]);
    expect(await audits()).toEqual([]);
  });

  it('an id or name with non-ASCII characters is rejected: id regex gives 400, a name keeps its letters', async () => {
    for (const id of ['prodüction', 'ürün', '生産', 'a b', 'a/b', '']) {
      const r = await put('u-engineer', { entries: [entry({ id })] });
      expect(r.status).toBe(400);
      expect(r.body.message).toMatch(/entries\.0/);
    }
    const rm = await put('u-engineer', { remove: [{ id: 'prodüction', periodStart: NOV }] });
    expect(rm.status).toBe(400);
    expect((await list()).body.entries).toEqual([]);
    // the id is a key and stays ASCII; the display name and unit are free text and keep their letters
    const ok = await put('u-engineer', { entries: [entry({ name: 'Fläche Größe', unit: 'm²' })] });
    expect(ok.status).toBe(200);
    expect(ok.body.entries[0]).toMatchObject({
      id: 'production',
      name: 'Fläche Größe',
      unit: 'm²',
    });
  });

  it('other bad bodies are 400: empty, unknown keys, bad or misaligned period, same entry in both lists', async () => {
    const bad: unknown[] = [
      {},
      { entries: [] },
      { entries: [], remove: [] },
      { entries: [entry()], extra: 1 },
      { entries: [entry({ periodGrain: 'week' })] },
      { entries: [entry({ periodStart: 'last month' })] },
      { entries: [entry({ periodStart: '2026-11-02T00:00:00+05:00' })] }, // not the 1st
      { entries: [entry({ periodStart: '2026-11-01T00:00:00Z' })] }, // not site midnight
      { entries: [entry({ periodGrain: 'year' })] }, // 1 Nov is not 1 Jan
      { entries: [entry({ name: '   ' })] },
      { entries: [entry()], remove: [{ id: 'production', periodStart: NOV }] },
    ];
    for (const b of bad) expect((await put('u-engineer', b)).status).toBe(400);
    expect((await list()).body.entries).toEqual([]);
  });

  it('the same period overwrites; another period is a second row; reads are in site time', async () => {
    await put('u-engineer', { entries: [entry(), entry({ periodStart: DEC, value: 5 })] });
    const second = await put('u-admin', { entries: [entry({ value: 1300, unit: 'tonnes' })] });
    expect(second.status).toBe(200);
    expect(second.body.entries).toHaveLength(2);
    const rows = (await list()).body.entries;
    expect(rows.map((r: Body) => [r.periodStart, r.value, r.unit])).toEqual([
      [NOV, 1300, 'tonnes'],
      [DEC, 5, 'units'],
    ]);
    expect(rows[0]).toMatchObject({ enteredBy: 'u-admin', siteId: 's1' });
    expect(typeof rows[0].enteredAt).toBe('string');
  });

  it('one period type per id: a year entry for a monthly id is 400 with a plain message, nothing stored', async () => {
    await put('u-engineer', { entries: [entry(), entry({ periodStart: DEC, value: 5 })] }); // two monthly rows
    const r = await put('u-engineer', {
      entries: [entry({ periodGrain: 'year', periodStart: '2026-01-01T00:00:00+05:00' })],
    });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe(
      'Production is entered per month; it cannot also have a year entry.',
    );
    expect((await list()).body.entries).toHaveLength(2);
    expect(await audits()).toHaveLength(1);
    // removing the monthly entry in the same save frees the id for another type
    const ok = await put('u-engineer', {
      remove: [
        { id: 'production', periodStart: NOV },
        { id: 'production', periodStart: DEC },
      ],
      entries: [entry({ periodGrain: 'year', periodStart: '2026-01-01T00:00:00+05:00' })],
    });
    expect(ok.status).toBe(200);
  });

  it('GET honours from and to on the period start', async () => {
    await put('u-engineer', { entries: [entry(), entry({ periodStart: DEC })] });
    const q = (s: string) => call('u-viewer', 'GET', `/kpi-denominators?${s}`);
    const from = encodeURIComponent(DEC);
    expect((await q(`from=${from}`)).body.entries.map((r: Body) => r.periodStart)).toEqual([DEC]);
    expect((await q(`to=${from}`)).body.entries.map((r: Body) => r.periodStart)).toEqual([NOV]);
    expect((await q('from=yesterday')).status).toBe(400);
  });

  it('a remove-only PUT works; removing an entry that is not there is fine and not counted', async () => {
    await put('u-engineer', { entries: [entry(), entry({ periodStart: DEC })] });
    const r = await put('u-engineer', {
      remove: [
        { id: 'production', periodStart: NOV },
        { id: 'nothing', periodStart: NOV },
      ],
    });
    expect(r.status).toBe(200);
    expect(r.body.entries.map((e: Body) => e.periodStart)).toEqual([DEC]);
    const last = (await audits()).at(-1);
    expect(last?.detail).toMatchObject({ upserted: 0, removed: 1, names: ['Production'] });
  });

  it('one audit row per save holds names, counts and old and new values; a 403 or 400 writes none', async () => {
    await put('u-operator', { entries: [entry()] });
    await put('u-engineer', { entries: [entry({ value: -1 })] });
    expect(await audits()).toEqual([]);
    await put('u-engineer', { entries: [entry()] });
    await put('u-admin', {
      entries: [
        entry({ value: 1500 }),
        entry({
          id: 'area',
          name: 'Floor area',
          unit: 'm2',
          periodStart: '2026-01-01T00:00:00+05:00',
          periodGrain: 'year',
          value: 900,
        }),
      ],
    });
    const rows = await audits();
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ actor_name: 'u-admin', target_type: 'kpi_denominator' });
    expect(rows[1].detail).toMatchObject({ upserted: 2, removed: 0 });
    expect(rows[1].detail.names.sort()).toEqual(['Floor area', 'Production']);
    expect(rows[1].detail.changes).toEqual(
      expect.arrayContaining([
        { id: 'production', periodStart: NOV, old: 1200, new: 1500 },
        { id: 'area', periodStart: '2026-01-01T00:00:00+05:00', old: null, new: 900 },
      ]),
    );
  });

  it('the audit detail carries old and new values for at most 20 entries', async () => {
    const entries = Array.from({ length: 30 }, (_, i) =>
      entry({ id: `k${i}`, name: `Input ${i}` }),
    );
    expect((await put('u-engineer', { entries })).status).toBe(200);
    const d = (await audits())[0].detail;
    expect(d.upserted).toBe(30);
    expect(d.changes).toHaveLength(20);
    expect(d.names.length).toBeLessThanOrEqual(20);
  });
});

/** The service on every engine (PostgreSQL always, SQL Server in the api-ci job app-mssql), over the repositories. */
describe.each(reportsEngines)('KPI inputs service: $name', ({ setup }) => {
  let c: ReportsCtx;
  let svc: KpiService;
  const req = {
    user: { id: 'u1', username: 'eve', displayName: 'Eve Ünï', role: 'engineer' },
  } as unknown as AuthedRequest;

  beforeAll(async () => {
    c = await setup();
    const hierarchy = { resolveSite: async () => 's1' } as unknown as HierarchyService;
    svc = new KpiService(c.kpi, hierarchy);
  });
  afterAll(async () => {
    await c?.teardown();
  });

  it('upserts, overwrites the same period, removes, and lists in site time with the entering user', async () => {
    await svc.put(undefined, { entries: [entry(), entry({ periodStart: DEC, value: 7 })] }, req);
    const res = await svc.put(undefined, { entries: [entry({ value: 1250.5 })] }, req);
    expect(res.entries.map((e) => [e.periodStart, e.value])).toEqual([
      [NOV, 1250.5],
      [DEC, 7],
    ]);
    expect(res.entries[0].enteredBy).toBe('Eve Ünï');
    expect(res.audit).toMatchObject({ upserted: 1, removed: 0 });
    const only = await svc.put(
      undefined,
      { remove: [{ id: 'production', periodStart: DEC }] },
      req,
    );
    expect(only.entries.map((e) => e.periodStart)).toEqual([NOV]);
    expect(only.audit).toMatchObject({ upserted: 0, removed: 1 });
    await expect(svc.put(undefined, { entries: [entry({ value: 0 })] }, req)).rejects.toThrow(
      /value/,
    );
    await expect(svc.put(undefined, { entries: [entry({ id: 'prodüct' })] }, req)).rejects.toThrow(
      /id/,
    );
    await expect(
      svc.put(
        undefined,
        { entries: [entry({ periodGrain: 'year', periodStart: '2026-01-01T00:00:00+05:00' })] },
        req,
      ),
    ).rejects.toThrow('Production is entered per month; it cannot also have a year entry.');
    expect(await svc.list(undefined, new Date('2026-12-01T00:00:00+05:00'))).toEqual([]);
  });
});

describe('KPI inputs: a change made from an out-of-date window', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  const STALE =
    'Someone changed or removed this entry after you opened this window. Nothing was saved. Close it and look again.';

  beforeAll(async () => {
    fixture = await createFixture(adminDsn as string);
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  const put = async (body: unknown) => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/kpi-denominators',
      headers: CSRF,
      payload: body as object,
    });
    return { status: res.statusCode, body: res.json() as Body };
  };
  const values = async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/kpi-denominators' });
    return (res.json() as Body).entries.map((e: Body) => [e.id, e.value]);
  };
  const was = (value: number) => ({ name: 'Production', unit: 'units', value });
  const gone = { id: 'production', periodStart: NOV };

  it('refuses an edit of an entry that was changed meanwhile, and stores nothing', async () => {
    expect((await put({ entries: [entry({ was: null })] })).status).toBe(200);
    expect((await put({ entries: [entry({ value: 1300, was: was(1200) })] })).status).toBe(200);
    const late = await put({
      entries: [
        entry({ id: 'area', name: 'Area', was: null }),
        entry({ value: 1400, was: was(1200) }),
      ],
    });
    expect(late.status).toBe(409);
    expect(late.body.message).toBe(STALE);
    expect(await values()).toEqual([['production', 1300]]);
    // added by someone else meanwhile: "it was not there" no longer holds
    expect((await put({ entries: [entry({ value: 5, was: null })] })).status).toBe(409);
    // the old value of a removal too
    expect((await put({ remove: [{ ...gone, was: was(1200) }] })).status).toBe(409);
    expect(await values()).toEqual([['production', 1300]]);
  });

  it('refuses an edit when only the unit differs', async () => {
    const other = { ...was(1300), unit: 'tonnes' };
    expect((await put({ entries: [entry({ value: 1400, was: other })] })).status).toBe(409);
    expect((await put({ remove: [{ ...gone, was: other }] })).status).toBe(409);
    expect(await values()).toEqual([['production', 1300]]);
  });

  it('refuses an edit of an entry that was removed meanwhile: it does not come back', async () => {
    expect((await put({ remove: [{ ...gone, was: was(1300) }] })).status).toBe(200);
    expect((await put({ entries: [entry({ value: 1400, was: was(1300) })] })).status).toBe(409);
    expect((await put({ remove: [{ ...gone, was: was(1300) }] })).status).toBe(409);
    expect(await values()).toEqual([]);
  });

  it('two edits of one value at the same time: one is saved, and the audit holds what it replaced', async () => {
    expect((await put({ entries: [entry({ was: null })] })).status).toBe(200);
    const both = await Promise.all(
      [1500, 1600].map((value) => put({ entries: [entry({ value, was: was(1200) })] })),
    );
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const pg = new Client({ connectionString: fixture.dsn });
    await pg.connect();
    try {
      const last = await pg.query(
        `SELECT detail FROM app.audit_event WHERE action = 'kpi_denominator_update' ORDER BY id DESC LIMIT 1`,
      );
      expect(last.rows[0].detail.changes).toMatchObject([{ old: 1200 }]);
    } finally {
      await pg.end();
    }
  });
});
