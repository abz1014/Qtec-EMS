import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  CSRF_HEADER,
  CSRF_VALUE,
  ROLES,
  Role,
  SESSION_COOKIE,
  type UtilityBillingResponse,
} from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { AppDbService } from '../src/app-db/app-db.service';
import { BillingRepository } from '../src/app-db/billing.repositories';
import { AuditRepository, SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';

/** Utility connections (F-4) against PostgreSQL: incomers, sanctioned load, bill dates, rights, audit, two sites. */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
const URL = '/billing/sites/s1';

describe('utility connections e2e (PostgreSQL)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let db: Client;
  const tokens = new Map<string, string>();

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    await db.query(`INSERT INTO site (id, name, timezone) VALUES ('s2', 'Second', 'Asia/Karachi')`);
    await db.query(`INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled) VALUES
      ('grid-a', 's1', 'Grid A', 'generic', 1, 'tcp1', true),
      ('grid-b', 's1', 'Grid B', 'generic', 2, 'tcp1', true),
      ('genset', 's1', 'Generator', 'generic', 3, 'tcp1', true),
      ('pv', 's1', 'Solar', 'generic', 4, 'tcp1', true),
      ('grid-old', 's1', 'Old incomer', 'generic', 5, 'tcp1', false),
      ('grid-s2', 's2', 'Grid S2', 'generic', 6, 'tcp1', true)`);
    await db.query(
      `INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('grid-old', '2026-11-01T00:00:00Z')`,
    );
    const node = (
      site: string,
      id: string,
      parent: string | null,
      kind: string,
      device: string | null,
    ) =>
      db.query(
        `INSERT INTO app.hierarchy_node (site_id, id, parent_id, kind, name, device_id, is_total, path, depth)
         VALUES ($1, $2, $3, $4, $2, $5, $6, $7, $8)`,
        [
          site,
          id,
          parent,
          kind,
          device,
          device !== null,
          `/${site}/${parent ?? ''}/${id}/`,
          parent ? 1 : 0,
        ],
      );
    await node('s1', 'root', null, 'site', null);
    for (const d of ['grid-a', 'grid-b', 'genset', 'pv', 'grid-old']) {
      await node('s1', `sup-${d}`, 'root', 'supply', null);
      await node('s1', `m-${d}`, `sup-${d}`, 'meter', d);
    }
    await node('s2', 'root', null, 'site', null);
    await node('s2', 'sup', 'root', 'supply', null);
    await node('s2', 'm', 'sup', 'meter', 'grid-s2');
    await db.query(
      `UPDATE app.hierarchy_node SET supply_type = 'generator' WHERE id = 'sup-genset'`,
    );
    await db.query(`UPDATE app.hierarchy_node SET supply_type = 'solar' WHERE id = 'sup-pv'`);

    // every session from here on is the API role, as installed: the grants of 0031 are in use
    const name = new globalThis.URL(fixture.dsn).pathname.slice(1);
    await db.query(`ALTER DATABASE ${name} SET role TO 'ems_app_rw'`);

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
    await db?.end();
    await fixture?.drop();
  });

  const call = async (
    who: Role | null,
    method: 'GET' | 'PUT' | 'POST' | 'DELETE',
    url: string,
    body?: unknown,
  ) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...CSRF,
        ...(who ? { cookie: `${SESSION_COOKIE}=${tokens.get(who)}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : null) as any };
  };

  const state = async (url = URL) =>
    (await call('viewer', 'GET', url)).body as UtilityBillingResponse;
  const byName = async (name: string) => (await state()).connections.find((c) => c.name === name)!;
  const main = () => byName('Utility connection');
  const second = () => byName('Second feed');

  /** The revision a screen that just loaded would send. */
  const rev = async (id: string, url = URL) =>
    (await state(url)).connections.find((c) => c.id === id)!.revision;

  it('runs as the API role, not as the database owner', async () => {
    const r = await app.get(AppDbService).query<{ u: string }>('SELECT current_user AS u');
    expect(r[0]!.u).toBe('ems_app_rw');
  });

  it('one connection takes every utility incomer; generator and solar take none', async () => {
    const s = await state();
    expect(s.connections).toHaveLength(1);
    expect(s.connections[0]).toMatchObject({
      billingDay: null,
      demandCombination: 'coincident',
      billDates: [],
      sanctionedLoads: [],
      sanctionedLoadKw: null,
      // grid-old was retired on 1 November, before the running bill: offered below, but it feeds nothing now
      incomerDeviceIds: ['grid-a', 'grid-b'],
    });
    expect(s.connections[0]!.currentBill.status).toBe('calendarMonth');
    expect(s.incomers.map((i) => [i.deviceId, i.supplyType, i.assignable])).toEqual([
      ['genset', 'generator', false],
      ['grid-a', 'utility', true],
      ['grid-b', 'utility', true],
      ['grid-old', 'utility', true],
      ['pv', 'solar', false],
    ]);
    expect(s.incomers.find((i) => i.deviceId === 'grid-old')!.retiredAt).toBe(
      '2026-11-01T00:00:00.000Z',
    );
    expect(s.unassignedDeviceIds).toEqual([]);
  });

  it('each role gets its rights and nothing more', async () => {
    const id = (await main()).id;
    const date = `${URL}/connections/${id}/bill-dates`;
    expect((await call(null, 'GET', URL)).status).toBe(401);
    for (const role of ['viewer', 'operator'] as const) {
      expect((await call(role, 'GET', URL)).status).toBe(200);
      expect((await call(role, 'POST', date, { date: '2026-10-05' })).status).toBe(403);
    }
    const adminOnly: [method: 'POST' | 'PUT' | 'DELETE', url: string][] = [
      ['POST', `${URL}/connections`],
      ['PUT', `${URL}/connections/${id}`],
      ['DELETE', `${URL}/connections/${id}`],
      ['PUT', `${URL}/connections/${id}/incomers`],
      ['POST', `${URL}/connections/${id}/sanctioned-loads`],
      ['PUT', `${URL}/connections/${id}/sanctioned-loads/x`],
      ['DELETE', `${URL}/connections/${id}/sanctioned-loads/x`],
    ];
    for (const [method, url] of adminOnly) {
      expect((await call('engineer', method, url, {})).status).toBe(403);
    }
    expect((await call('engineer', 'POST', date, { date: '2026-10-05' })).status).toBe(201);
    expect(
      (await call('engineer', 'PUT', `${date}/2026-10-05`, { date: '2026-10-06' })).status,
    ).toBe(200);
    expect((await call('engineer', 'DELETE', `${date}/2026-10-06`)).status).toBe(200);
  });

  it('keeps bill dates exactly as typed and cuts the running bill from them', async () => {
    const id = (await main()).id;
    const date = `${URL}/connections/${id}/bill-dates`;
    for (const d of ['2026-12-07', '2026-11-05']) {
      expect((await call('engineer', 'POST', date, { date: d })).status).toBe(201);
    }
    const c = await main();
    expect(c.billDates).toEqual(['2026-11-05', '2026-12-07']);
    expect((await call('engineer', 'POST', date, { date: '2026-11-05' })).status).toBe(409);
    expect((await call('engineer', 'POST', date, { date: '2026-02-30' })).status).toBe(400);
    expect(
      (await call('engineer', 'PUT', `${date}/2026-11-05`, { date: '2026-12-07' })).status,
    ).toBe(409);
    expect((await call('engineer', 'DELETE', `${date}/2026-01-01`)).status).toBe(404);
    expect((await call('engineer', 'DELETE', `${date}/nonsense`)).status).toBe(400);
  });

  it('warns about a long bill and says that a new billing day moves past bills', async () => {
    let c = await main();
    const date = `${URL}/connections/${c.id}/bill-dates`;
    // no date typed between 5 January and 5 March: one long bill
    for (const d of ['2027-01-05', '2027-03-05']) {
      await call('engineer', 'POST', date, { date: d });
    }
    expect((await state()).warnings.join(' ')).toContain(
      'the bill from 5 January 2027 to 4 March 2027 is 59 days long',
    );
    for (const d of ['2027-01-05', '2027-03-05']) await call('engineer', 'DELETE', `${date}/${d}`);
    expect((await state()).warnings).toEqual([]);

    c = await main();
    const save = (billingDay: number | null, revision: number) =>
      call('admin', 'PUT', `${URL}/connections/${c.id}`, { revision, name: c.name, billingDay });
    const moved = await save(7, c.revision);
    expect((moved.body as UtilityBillingResponse).warnings.join(' ')).toContain('past ones too');
    const same = await save(7, (await main()).revision);
    expect((same.body as UtilityBillingResponse).warnings).toEqual([]);
    await save(null, (await main()).revision);
  });

  it('adds sanctioned loads from a date, one per date, and corrects them with the revision', async () => {
    const id = (await main()).id;
    const loads = `${URL}/connections/${id}/sanctioned-loads`;
    const add = async (startDate: string | null, kw: number) =>
      call('admin', 'POST', loads, { startDate, kw, revision: await rev(id) });
    const first = await rev(id);
    expect((await add(null, 1100)).status).toBe(201);
    expect(await rev(id)).toBe(first + 1);
    expect((await add('2027-01-01', 1400)).status).toBe(201);
    expect((await add('2027-01-01', 1)).status).toBe(409);
    expect((await add(null, 1)).status).toBe(409);
    expect((await add(null, -5)).status).toBe(400);
    const huge = await add('2028-01-01', 10_000_001);
    expect([huge.status, huge.body.message]).toEqual([
      400,
      'The sanctioned load is a number of kW above 0, up to 10,000,000.',
    ]);
    const c = await main();
    expect(c.sanctionedLoads.map((l) => [l.startDate, l.kw])).toEqual([
      [null, 1100],
      ['2027-01-01', 1400],
    ]);
    const later = c.sanctionedLoads[1]!;
    const body = { startDate: '2027-02-01', kw: 1500 };
    expect(
      (await call('admin', 'PUT', `${loads}/${later.id}`, { ...body, revision: c.revision - 1 }))
        .status,
    ).toBe(409);
    expect(
      (await call('admin', 'PUT', `${loads}/${later.id}`, { ...body, revision: c.revision }))
        .status,
    ).toBe(200);
    // the correction raised the revision
    expect(await rev(id)).toBe(c.revision + 1);
    const remove = async () =>
      call('admin', 'DELETE', `${loads}/${later.id}?revision=${await rev(id)}`);
    expect((await remove()).status).toBe(200);
    expect((await remove()).status).toBe(404);
  });

  it('refuses every change from a screen older than somebody else’s entry', async () => {
    expect((await call('admin', 'POST', `${URL}/connections`, { name: 'B' })).status).toBe(201);
    const b = await byName('B');
    const url = `${URL}/connections/${b.id}`;
    // the engineer types a date after the admin's screen loaded
    expect(
      (await call('engineer', 'POST', `${url}/bill-dates`, { date: '2027-06-05' })).status,
    ).toBe(201);
    const old = b.revision;
    expect((await call('admin', 'DELETE', `${url}?revision=${old}`)).status).toBe(409);
    expect((await byName('B')).billDates).toEqual(['2027-06-05']);
    const load = { startDate: null, kw: 5 };
    expect(
      (await call('admin', 'POST', `${url}/sanctioned-loads`, { ...load, revision: old })).status,
    ).toBe(409);
    expect(
      (
        await call('admin', 'POST', `${url}/sanctioned-loads`, {
          ...load,
          revision: await rev(b.id),
        })
      ).status,
    ).toBe(201);
    const stored = (await byName('B')).sanctionedLoads[0]!.id;
    const loaded = await rev(b.id);

    // each kind of change makes the screen old
    const date = `${url}/bill-dates`;
    const changes = [
      () => call('engineer', 'PUT', `${date}/2027-06-05`, { date: '2027-06-06' }),
      () => call('engineer', 'DELETE', `${date}/2027-06-06`),
      async () =>
        call('admin', 'PUT', `${url}/incomers`, { revision: await rev(b.id), deviceIds: [] }),
    ];
    for (const change of changes) {
      const before = await rev(b.id);
      expect((await change()).status).toBe(200);
      expect(await rev(b.id)).toBe(before + 1);
    }
    expect(
      (await call('admin', 'DELETE', `${url}/sanctioned-loads/${stored}?revision=${loaded}`))
        .status,
    ).toBe(409);
    expect((await call('admin', 'DELETE', `${url}?revision=${loaded}`)).status).toBe(409);
    for (const bad of ['', '?revision=', '?revision=x', '?revision=0']) {
      expect((await call('admin', 'DELETE', `${url}${bad}`)).status).toBe(400);
      expect(
        (await call('admin', 'DELETE', `${url}/sanctioned-loads/${stored}${bad}`)).status,
      ).toBe(400);
    }
    expect((await call('admin', 'DELETE', `${url}?revision=${await rev(b.id)}`)).status).toBe(200);
  });

  it('refuses a name with a control character', async () => {
    for (const name of ['a\u0000b', 'a\tb', 'a\u007fb']) {
      expect((await call('admin', 'POST', `${URL}/connections`, { name })).status).toBe(400);
    }
  });

  it('does not say bills moved when the billing day goes from empty to 1 or back', async () => {
    const c = await main();
    for (const billingDay of [1, null]) {
      const res = await call('admin', 'PUT', `${URL}/connections/${c.id}`, {
        revision: await rev(c.id),
        name: c.name,
        billingDay,
      });
      expect((res.body as UtilityBillingResponse).warnings).toEqual([]);
    }
  });

  it('a change waits for the site lock', async () => {
    const id = (await main()).id;
    await db.query('BEGIN');
    await db.query(`SELECT pg_advisory_xact_lock(hashtextextended('utility_billing:s1', 0))`);
    let done = false;
    const request = call('engineer', 'POST', `${URL}/connections/${id}/bill-dates`, {
      date: '2027-09-05',
    }).then((r) => {
      done = true;
      return r;
    });
    // until the request is seen waiting for the lock, or ends without having waited
    let waiting = false;
    while (!waiting && !done) {
      const r = await db.query(
        `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
      );
      waiting = r.rowCount! > 0;
    }
    await db.query('COMMIT');
    expect([waiting, (await request).status]).toEqual([true, 201]);
    await call('engineer', 'DELETE', `${URL}/connections/${id}/bill-dates/2027-09-05`);
  });

  it('two connections: an unassigned incomer is reported, not guessed', async () => {
    expect(
      (await call('admin', 'POST', `${URL}/connections`, { name: 'Second feed' })).status,
    ).toBe(201);
    expect(
      (await call('admin', 'POST', `${URL}/connections`, { name: 'second FEED' })).status,
    ).toBe(409);
    const s = await state();
    expect(s.connections.map((c) => c.incomerDeviceIds)).toEqual([[], []]);
    expect(s.unassignedDeviceIds).toEqual(['grid-a', 'grid-b']);
    expect(s.warnings).toEqual([
      'Grid A is not assigned to any connection, so no bill includes it.',
      'Grid B is not assigned to any connection, so no bill includes it.',
    ]);
  });

  it('an incomer belongs to one connection; generator, solar and foreign meters are refused', async () => {
    const a = await main();
    const b = await second();
    const put = (c: { id: string; revision: number }, deviceIds: string[]) =>
      call('admin', 'PUT', `${URL}/connections/${c.id}/incomers`, {
        revision: c.revision,
        deviceIds,
      });
    expect((await put(a, ['grid-a'])).status).toBe(200);
    const twice = await put(b, ['grid-a']);
    expect(twice.status).toBe(409);
    expect(twice.body.message).toContain('one bill at most');
    for (const bad of ['genset', 'pv', 'grid-s2', 'mtr-10', 'nothing']) {
      expect((await put(b, [bad])).status).toBe(400);
    }
    expect((await put(b, ['grid-b', 'grid-b'])).status).toBe(400);
    // a retired incomer with a date still counts for its past, so it can be assigned
    expect((await put(b, ['grid-b', 'grid-old'])).status).toBe(200);
    expect((await state()).unassignedDeviceIds).toEqual([]);
    expect((await second()).incomerDeviceIds).toEqual(['grid-b']);
    expect((await second()).assignedDeviceIds).toEqual(['grid-b', 'grid-old']);
  });

  it('a meter that stops counting stays stored, is reported and can be taken off', async () => {
    await db.query(`DELETE FROM app.device_retirement WHERE device_id = 'grid-old'`);
    let b = await second();
    expect(b.assignedDeviceIds).toEqual(['grid-b', 'grid-old']);
    expect(b.incomerDeviceIds).toEqual(['grid-b']);
    let s = await state();
    expect(s.warnings).toContain(
      'Old incomer is retired but has no retirement date, so no bill includes it, not even past ones. ' +
        'Enter its retirement date on the Setup > Hierarchy page (Retired meters) and keep it on "Second feed".',
    );
    expect(s.incomers.find((i) => i.deviceId === 'grid-old')).toMatchObject({
      assignable: false,
      connectionId: b.id,
    });
    expect(s.warnings.filter((w) => w.includes('retired but has no retirement date'))).toHaveLength(
      1,
    );
    const url = `${URL}/connections/${b.id}/incomers`;
    expect(
      (await call('admin', 'PUT', url, { revision: b.revision, deviceIds: ['grid-b', 'grid-old'] }))
        .status,
    ).toBe(200);
    b = await second();
    expect(
      (await call('admin', 'PUT', url, { revision: b.revision, deviceIds: ['grid-b'] })).status,
    ).toBe(200);
    b = await second();
    const refused = await call('admin', 'PUT', url, {
      revision: b.revision,
      deviceIds: ['grid-b', 'grid-old'],
    });
    expect([refused.status, refused.body.message]).toEqual([
      400,
      'Old incomer is retired and has no retirement date. Enter the date on the Setup > Hierarchy page first.',
    ]);
    s = await state();
    expect(s.warnings).toContain(
      'Old incomer is retired but has no retirement date, so no bill includes it, not even past ones. ' +
        'Enter its retirement date on the Setup > Hierarchy page (Retired meters).',
    );
  });

  it('shows the connection of an assigned generator meter', async () => {
    const b = await second();
    await db.query(
      `INSERT INTO app.utility_incomer (device_id, connection_id) VALUES ('genset', $1)`,
      [b.id],
    );
    const s = await state();
    await db.query(`DELETE FROM app.utility_incomer WHERE device_id = 'genset'`);
    expect(s.incomers.find((i) => i.deviceId === 'genset')!.connectionId).toBe(b.id);
  });

  it('a saved change is audited even when it cannot be read back', async () => {
    const id = (await main()).id;
    const date = `${URL}/connections/${id}/bill-dates`;
    const spy = jest
      .spyOn(app.get(BillingRepository), 'list')
      .mockRejectedValueOnce(new Error('connection lost'));
    const res = await call('engineer', 'POST', date, { date: '2027-11-05' });
    spy.mockRestore();
    expect([res.status, res.body.message]).toEqual([
      500,
      'Your change was saved, but it could not be shown. Reload the page.',
    ]);
    expect((await main()).billDates).toContain('2027-11-05');
    const stored = await db.query(
      `SELECT created_by FROM app.billing_period WHERE connection_id = $1 AND reading_date = '2027-11-05'`,
      [id],
    );
    expect(stored.rows[0].created_by).toBe('u-engineer');
    const events = await app.get(AuditRepository).list({ limit: 500 });
    expect(
      events.filter((e) => e.action === 'bill_date_create' && e.targetId === id)[0]!.detail,
    ).toMatchObject({ connection: 'Utility connection', after: { date: '2027-11-05' } });
    await call('engineer', 'DELETE', `${date}/2027-11-05`);
    const gone = await call('engineer', 'DELETE', `${date}/2027-11-05`);
    expect(gone.body.message).toBe(
      'The bill date 5 November 2027 is no longer there. Reload the page.',
    );
  });

  it('of two people saving at once, one wins and one is told', async () => {
    const a = await main();
    const rename = (name: string) =>
      call('admin', 'PUT', `${URL}/connections/${a.id}`, {
        revision: a.revision,
        name,
        billingDay: null,
      });
    const renamed = await Promise.all([rename('Utility connection'), rename('Utility connection')]);
    expect(renamed.map((r) => r.status).sort()).toEqual([200, 409]);

    const date = `${URL}/connections/${a.id}/bill-dates`;
    const added = await Promise.all(
      [0, 1].map(() => call('engineer', 'POST', date, { date: '2027-03-05' })),
    );
    expect(added.map((r) => r.status).sort()).toEqual([201, 409]);

    // the same free meter to two connections at once
    const a2 = await main();
    await call('admin', 'PUT', `${URL}/connections/${a2.id}/incomers`, {
      revision: a2.revision,
      deviceIds: [],
    });
    const both = [await main(), await second()];
    const assigned = await Promise.all(
      both.map((c) =>
        call('admin', 'PUT', `${URL}/connections/${c.id}/incomers`, {
          revision: c.revision,
          deviceIds: ['grid-a'],
        }),
      ),
    );
    expect(assigned.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('stores how demand is added and says that the second way is not used yet', async () => {
    const b = await second();
    const url = `${URL}/connections/${b.id}`;
    const body = { name: 'Second feed', billingDay: null };
    expect(
      (
        await call('admin', 'PUT', url, {
          ...body,
          revision: b.revision,
          demandCombination: 'other',
        })
      ).status,
    ).toBe(400);
    const saved = await call('admin', 'PUT', url, {
      ...body,
      revision: b.revision,
      demandCombination: 'separatePeaks',
    });
    expect(saved.status).toBe(200);
    expect((saved.body as UtilityBillingResponse).warnings.join(' ')).toContain(
      'saved but changes no figure yet',
    );
    // left out = unchanged
    const c = await second();
    await call('admin', 'PUT', url, { ...body, revision: c.revision });
    expect((await second()).demandCombination).toBe('separatePeaks');
  });

  it('will not delete a connection while meters are assigned to it', async () => {
    const b = await second();
    const res = await call('admin', 'DELETE', `${URL}/connections/${b.id}?revision=${b.revision}`);
    expect(res.status).toBe(409);
    expect(res.body.message).toContain('still has meters assigned');
    expect((await second()).assignedDeviceIds.length).toBeGreaterThan(0);
  });

  it('keeps two sites apart', async () => {
    const other = await state('/billing/sites/s2');
    expect(other.connections).toHaveLength(1);
    expect(other.connections[0]!.billDates).toEqual([]);
    expect(other.connections[0]!.incomerDeviceIds).toEqual(['grid-s2']);
    const s1 = (await main()).id;
    for (const [method, url, body] of [
      ['POST', `/billing/sites/s2/connections/${s1}/bill-dates`, { date: '2027-01-05' }],
      ['DELETE', `/billing/sites/s2/connections/${s1}?revision=1`, undefined],
      [
        'POST',
        `/billing/sites/s2/connections/${s1}/sanctioned-loads`,
        { startDate: null, kw: 5, revision: 1 },
      ],
    ] as const) {
      expect((await call('admin', method, url, body)).status).toBe(404);
    }
    expect((await call('admin', 'GET', '/billing/sites/nope')).status).toBe(404);
    const only = other.connections[0]!.id;
    expect(
      (
        await call(
          'admin',
          'DELETE',
          `/billing/sites/s2/connections/${only}?revision=${await rev(only, '/billing/sites/s2')}`,
        )
      ).status,
    ).toBe(409);
  });

  it('writes an audit row with old and new values for every change', async () => {
    const b = await second();
    const date = `${URL}/connections/${b.id}/bill-dates`;
    await call('engineer', 'POST', date, { date: '2027-04-05' });
    await call('engineer', 'PUT', `${date}/2027-04-05`, { date: '2027-04-07' });
    await call('engineer', 'DELETE', `${date}/2027-04-07`);
    await call('engineer', 'POST', date, { date: '2027-05-05' });
    const c = await second();
    await call('admin', 'PUT', `${URL}/connections/${c.id}`, {
      revision: c.revision,
      name: 'Second feed',
      billingDay: 7,
    });
    await call('admin', 'PUT', `${URL}/connections/${c.id}`, {
      revision: await rev(c.id),
      name: 'Second feed',
      billingDay: 9,
    });
    const d = await second();
    expect(d.assignedDeviceIds.length).toBeGreaterThan(0);
    await call('admin', 'PUT', `${URL}/connections/${d.id}/incomers`, {
      revision: d.revision,
      deviceIds: [],
    });
    expect(
      (await call('admin', 'DELETE', `${URL}/connections/${c.id}?revision=${await rev(c.id)}`))
        .status,
    ).toBe(200);

    const events = await app.get(AuditRepository).list({ limit: 500 });
    const of = (action: string) => events.filter((e) => e.action === action);
    for (const action of [
      'utility_connection_create',
      'utility_connection_update',
      'utility_connection_delete',
      'utility_incomers_update',
      'sanctioned_load_create',
      'sanctioned_load_update',
      'sanctioned_load_delete',
      'bill_date_create',
      'bill_date_update',
      'bill_date_delete',
    ]) {
      expect([action, of(action).length > 0]).toEqual([action, true]);
    }
    expect(of('bill_date_update')[0]).toMatchObject({
      actorName: 'u-engineer',
      targetId: c.id,
      detail: { siteId: 's1', before: { date: '2027-04-05' }, after: { date: '2027-04-07' } },
    });
    expect(of('sanctioned_load_update')[0]!.detail).toMatchObject({
      before: { startDate: '2027-01-01', kw: 1400 },
      after: { startDate: '2027-02-01', kw: 1500 },
    });
    expect(of('utility_connection_delete')[0]!.detail).toMatchObject({
      before: { name: 'Second feed', billingDay: 9, billDates: ['2027-05-05'] },
    });
    expect(of('utility_connection_update')[0]!.detail).toMatchObject({
      before: { billingDay: 7 },
      after: { billingDay: 9 },
    });
    expect(of('utility_incomers_update')[0]!.detail).toMatchObject({
      connection: 'Second feed',
      // which of the two the second feed holds depends on who won the race for Grid A above
      before: {
        deviceIds: d.assignedDeviceIds,
        meters: d.assignedDeviceIds.map((x) => ({ 'grid-a': 'Grid A', 'grid-b': 'Grid B' })[x]),
      },
      after: { deviceIds: [], meters: [] },
    });
    // a refused change leaves no row: only the successful creates (the second feed and "B")
    expect(of('utility_connection_create')).toHaveLength(2);
  });

  it('a meter moved to another site: refused with its name, reported, and can be taken off', async () => {
    const id = (await main()).id;
    const url = `${URL}/connections/${id}/incomers`;
    const save = async (deviceIds: string[]) =>
      call('admin', 'PUT', url, { revision: await rev(id), deviceIds });
    await db.query('DELETE FROM app.utility_incomer');
    expect((await save(['grid-a', 'grid-b'])).status).toBe(200);
    // the collector's site file now names another site for Grid A
    await db.query(`UPDATE public.device SET site_id = 's2' WHERE id = 'grid-a'`);
    try {
      const refused = await save(['grid-a', 'grid-b']);
      expect([refused.status, refused.body.message]).toEqual([
        400,
        'Grid A now belongs to another site. Take it off this connection.',
      ]);
      let s = await state();
      // the hierarchy warning is only for a meter that is on no connection
      expect(s.warnings.join(' ')).not.toContain('still in this site');
      expect(s.warnings).toContain(
        '"Utility connection": Grid A now belongs to another site. Take it off this connection.',
      );
      // still in this site's tree, so still counted until it is taken out
      expect(s.warnings.join(' ')).not.toContain('not in this site');
      expect(s.incomers.find((i) => i.deviceId === 'grid-a')!.assignable).toBe(false);

      expect((await save(['grid-b'])).status).toBe(200);
      s = await state();
      expect(s.warnings).toContain(
        "Grid A now belongs to another site but is still in this site's hierarchy. Remove it from the hierarchy.",
      );
      expect(s.warnings.join(' ')).not.toContain('Grid A is not assigned');

      expect((await save([])).status).toBe(200);
      // never a second warning that it is "not assigned", with two connections
      expect((await call('admin', 'POST', `${URL}/connections`, { name: 'Two' })).status).toBe(201);
      s = await state();
      expect(s.unassignedDeviceIds).toContain('grid-b');
      expect(s.unassignedDeviceIds).not.toContain('grid-a');
      expect(s.warnings.join(' ')).not.toContain('Grid A is not assigned');
      // not on the connection: another text
      const two = await byName('Two');
      const added = await call('admin', 'PUT', `${URL}/connections/${two.id}/incomers`, {
        revision: two.revision,
        deviceIds: ['grid-a'],
      });
      expect([added.status, added.body.message]).toEqual([
        400,
        "Grid A now belongs to another site and cannot be assigned here. Remove it from this site's hierarchy.",
      ]);
      await call('admin', 'DELETE', `${URL}/connections/${two.id}?revision=${await rev(two.id)}`);

      // out of the tree but still assigned: in this site's bills no longer
      await db.query(
        `INSERT INTO app.utility_incomer (device_id, connection_id) VALUES ('grid-old', $1)
         ON CONFLICT (device_id) DO UPDATE SET connection_id = EXCLUDED.connection_id`,
        [id],
      );
      await db.query(`UPDATE public.device SET site_id = 's2' WHERE id = 'grid-old'`);
      await db.query(`DELETE FROM app.hierarchy_node WHERE site_id = 's1' AND id = 'm-grid-old'`);
      s = await state();
      expect(s.warnings).toContain("Old incomer is not in this site's bills.");
      expect(s.warnings.join(' ')).not.toContain('so no bill includes it');
      // out of the tree it is still refused by name while it is on the connection
      const kept = await save(['grid-b', 'grid-old']);
      expect([kept.status, kept.body.message]).toEqual([
        400,
        'Old incomer now belongs to another site. Take it off this connection.',
      ]);
      expect((await save(['grid-b'])).status).toBe(200);
    } finally {
      await db.query(`UPDATE public.device SET site_id = 's1' WHERE id IN ('grid-a', 'grid-old')`);
    }
  });

  it('audits every kind of change before the new state is read', async () => {
    const count = async (action: string) =>
      (await app.get(AuditRepository).list({ limit: 500 })).filter((e) => e.action === action)
        .length;
    /** The change is saved, the read after it fails: the audit entry must be there all the same. */
    const unread = async (action: string, ...request: Parameters<typeof call>) => {
      const before = await count(action);
      const spy = jest
        .spyOn(app.get(BillingRepository), 'list')
        .mockRejectedValueOnce(new Error('connection lost'));
      const res = await call(...request);
      spy.mockRestore();
      expect([action, res.status, await count(action)]).toEqual([action, 500, before + 1]);
    };
    const all = `${URL}/connections`;
    await unread('utility_connection_create', 'admin', 'POST', all, { name: 'Unread' });
    const id = (await byName('Unread')).id;
    const url = `${all}/${id}`;
    await unread('utility_connection_update', 'admin', 'PUT', url, {
      revision: await rev(id),
      name: 'Unread',
      billingDay: 3,
    });
    await unread('utility_incomers_update', 'admin', 'PUT', `${url}/incomers`, {
      revision: await rev(id),
      deviceIds: [],
    });
    const loads = `${url}/sanctioned-loads`;
    await unread('sanctioned_load_create', 'admin', 'POST', loads, {
      revision: await rev(id),
      startDate: null,
      kw: 5,
    });
    const load = `${loads}/${(await byName('Unread')).sanctionedLoads[0]!.id}`;
    await unread('sanctioned_load_update', 'admin', 'PUT', load, {
      revision: await rev(id),
      startDate: null,
      kw: 6,
    });
    await unread('sanctioned_load_delete', 'admin', 'DELETE', `${load}?revision=${await rev(id)}`);
    const dates = `${url}/bill-dates`;
    await unread('bill_date_create', 'engineer', 'POST', dates, { date: '2027-01-05' });
    await unread('bill_date_update', 'engineer', 'PUT', `${dates}/2027-01-05`, {
      date: '2027-01-06',
    });
    await unread('bill_date_delete', 'engineer', 'DELETE', `${dates}/2027-01-06`);
    await unread(
      'utility_connection_delete',
      'admin',
      'DELETE',
      `${url}?revision=${await rev(id)}`,
    );
  });
});
