import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, ROLES, Role, SESSION_COOKIE } from '@qtech-ems/contracts';
import { createApp } from '../src/app.factory';
import { AuditRepository, SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
const doc = (name: string, gadgets: unknown[] = []) => ({
  id: 'dash-1',
  name,
  schemaVersion: 1,
  gadgets,
});
const gadget = (id: string) => ({
  id,
  type: 'kpi',
  title: `Gadget ${id}`,
  span: 3,
  sources: [{ kind: 'device', id: 'mtr-10' }],
});

describe('library e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let users: UserRepository;
  let sessions: SessionRepository;
  const tokens = new Map<string, string>();

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      liveUrl: undefined,
    });
    users = app.get(UserRepository);
    sessions = app.get(SessionRepository);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const mk = async (username: string, role: Role) => {
      const u = await users.create({ username, displayName: username, role, passwordHash: '!' });
      const token = randomBytes(32).toString('base64url');
      await sessions.create({
        tokenHash: hashToken(token),
        userId: u.id,
        expiresAt: new Date(Date.now() + 3_600_000),
        ip: null,
        userAgent: null,
      });
      tokens.set(username, token);
    };
    for (const role of ROLES) await mk(`u-${role}`, role);
    await mk('op2', 'operator');
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  const call = async (
    who: string,
    method: string,
    url: string,
    opts: { body?: unknown; ifMatch?: string | number } = {},
  ) => {
    const res = await app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      headers: {
        ...CSRF,
        cookie: `${SESSION_COOKIE}=${tokens.get(who)}`,
        ...(opts.ifMatch === undefined ? {} : { 'if-match': String(opts.ifMatch) }),
      },
      ...(opts.body === undefined ? {} : { payload: opts.body as object }),
    });
    const text = res.body;
    return {
      status: res.statusCode,
      etag: res.headers.etag as string | undefined,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: (text ? JSON.parse(text) : null) as any,
    };
  };

  const save = (who: string, scope: 'private' | 'shared', name: string, d = doc(name)) =>
    call(who, 'POST', '/library/items', { body: { kind: 'dashboard', scope, name, doc: d } });

  it('operator saves to My; operator writing Shared is 403; engineer saves Shared', async () => {
    const mine = await save('u-operator', 'private', 'My board');
    expect(mine.status).toBe(201);
    expect(mine.body).toMatchObject({
      scope: 'private',
      name: 'My board',
      revision: 1,
      kind: 'dashboard',
      siteId: 's1',
      ownerName: 'u-operator',
    });
    expect(mine.etag).toBe('"1"');

    const denied = await save('u-operator', 'shared', 'Nope');
    expect(denied.status).toBe(403);
    expect(denied.body.message).toMatch(/engineer/);
    expect((await save('u-viewer', 'private', 'Nope')).status).toBe(403);

    const shared = await save('u-engineer', 'shared', 'Plant board');
    expect(shared.status).toBe(201);
    expect(shared.body.scope).toBe('shared');
    expect((await save('u-admin', 'shared', 'Admin board')).status).toBe(201);
  });

  it('stores a report run (kind report) and rejects a dashboard doc or a malformed run', async () => {
    const run = {
      schemaVersion: 1,
      template: 'energy_usage',
      siteId: 's1',
      siteName: 'Site',
      tz: 'Asia/Karachi',
      generatedAt: '2026-12-03T10:00:00+05:00',
      generatedBy: 'u-operator',
      period: {
        preset: 'month_prev',
        label: 'Last month',
        from: '2026-11-01T00:00:00+05:00',
        to: '2026-12-01T00:00:00+05:00',
      },
      rollup: 'day',
      tagKey: 'e_act_del',
      unit: 'kWh',
      includeQuality: true,
      sources: [
        {
          id: 'n1',
          label: 'Main Incomer',
          mode: 'total',
          meterCount: 1,
          total: 12.5,
          complete: true,
          partialBuckets: 0,
          gapBuckets: 0,
          resetBuckets: 0,
          missingBuckets: 0,
        },
      ],
      buckets: [{ ts: '2026-11-01T00:00:00+05:00', values: [12.5], flags: 0 }],
      notes: [],
    };
    const post = (d: unknown, who = 'u-operator') =>
      call(who, 'POST', '/library/items', {
        body: {
          kind: 'report',
          scope: 'private',
          name: 'Energy usage, Nov',
          folder: 'Energy usage',
          doc: d,
        },
      });
    const ok = await post(run);
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({
      kind: 'report',
      scope: 'private',
      revision: 1,
      schemaVersion: 1,
    });
    expect(ok.body.doc.sources[0].total).toBe(12.5);
    expect((await post(doc('wrong kind'))).status).toBe(400);
    expect((await post({ ...run, buckets: 'x' })).status).toBe(400);
    expect((await post(run, 'u-viewer')).status).toBe(403);

    const list = await call('u-operator', 'GET', '/library?kind=report');
    expect(list.body.mine.map((i: { name: string }) => i.name)).toEqual(['Energy usage, Nov']);
    const dash = await call('u-operator', 'GET', '/library?kind=dashboard');
    expect(dash.body.mine.map((i: { name: string }) => i.name)).not.toContain('Energy usage, Nov');
    expect((await call('op2', 'GET', `/library/items/${ok.body.id}`)).status).toBe(404);
    expect(
      (await call('u-operator', 'DELETE', `/library/items/${ok.body.id}`, { ifMatch: 1 })).status,
    ).toBe(204);
  });

  it('stores a server report run (templates 2 to 6) and rejects junk', async () => {
    const model = {
      title: 'Demand / MDI',
      subtitle: 'Peak demand',
      generatedAt: '2026-12-03T10:00:00+05:00',
      generatedBy: 'u-operator',
      meta: {
        siteName: 'Site',
        sourcesText: 'Site total',
        periodText: '01 Dec 2026 to 02 Dec 2026 (Pakistan Time)',
        rollupText: 'Daily',
      },
      kpis: [{ label: 'Peak demand', value: '1,820', unit: 'kW', note: null }],
      chart: {
        kind: 'line',
        categories: ['01 Dec', '02 Dec'],
        series: [{ name: 'Peak demand', data: [1700, null] }],
        yName: 'kW',
      },
      table: {
        headers: ['Period', 'Peak (kW)'],
        rows: [
          ['01 Dec', 1700],
          ['02 Dec', null],
        ],
      },
      subTables: [],
      notes: [],
    };
    const run = {
      schemaVersion: 1,
      template: 'demand_mdi',
      params: {
        template: 'demand_mdi',
        sources: [],
        period: 'custom',
        from: '2026-12-01T00:00:00+05:00',
        to: '2026-12-03T00:00:00+05:00',
        rollup: 'day',
      },
      model,
      generatedAt: '2026-12-03T10:00:00+05:00',
      generatedBy: 'u-operator',
    };
    const post = (d: unknown, who = 'u-operator') =>
      call(who, 'POST', '/library/items', {
        body: {
          kind: 'report',
          scope: 'private',
          name: 'Demand / MDI, Dec',
          folder: 'Demand / MDI',
          doc: d,
        },
      });
    const ok = await post(run);
    expect(ok.status).toBe(201);
    expect(ok.body.doc.model.table.rows[1]).toEqual(['02 Dec', null]);
    expect((await post({ ...run, template: 'energy_usage' })).status).toBe(400);
    expect((await post({ ...run, template: 'nope' })).status).toBe(400);
    // the stored template must be the template the params were built for
    expect((await post({ ...run, template: 'co2' })).status).toBe(400);
    expect(
      (await post({ ...run, params: { ...run.params, options: { x: 'y'.repeat(3000) } } })).status,
    ).toBe(400);
    expect((await post({ ...run, model: { ...model, chart: { kind: 'pie' } } })).status).toBe(400);
    expect(
      (await post({ ...run, params: { ...run.params, period: 'custom', to: undefined } })).status,
    ).toBe(400);
    expect((await post({ template: 'co2' })).status).toBe(400);
    expect((await post(run, 'u-viewer')).status).toBe(403);
    expect(
      (await call('u-operator', 'DELETE', `/library/items/${ok.body.id}`, { ifMatch: 1 })).status,
    ).toBe(204);
  });

  it('stores trend and alarm_view docs; invalid docs are 400 with formatIssues text; role matrix; audited', async () => {
    const trend = {
      schemaVersion: 1,
      series: [{ source: { kind: 'device', id: 'd1' }, tagKey: 'p_total' }],
    };
    const view = { schemaVersion: 1, view: 'active', priority: ['high'] };
    const post = (kind: string, d: unknown, who = 'u-operator', scope = 'private') =>
      call(who, 'POST', '/library/items', { body: { kind, scope, name: `${kind} item`, doc: d } });
    for (const [kind, good, bad] of [
      ['trend', trend, { ...trend, series: [] }],
      ['alarm_view', view, { ...view, view: 'nope' }],
    ] as const) {
      const ok = await post(kind, good);
      expect(ok.status).toBe(201);
      expect(ok.body).toMatchObject({ kind, scope: 'private', revision: 1, schemaVersion: 1 });
      const badRes = await post(kind, bad);
      expect(badRes.status).toBe(400);
      expect(badRes.body.message).toMatch(/^doc: \S+/);
      expect((await post(kind, { foo: 1 })).status).toBe(400);
      expect((await post(kind, good, 'u-viewer')).status).toBe(403);
      expect((await post(kind, good, 'u-operator', 'shared')).status).toBe(403);
      const sh = await post(kind, good, 'u-engineer', 'shared');
      expect(sh.status).toBe(201);
      const put = await call('u-engineer', 'PUT', `/library/items/${sh.body.id}`, {
        body: { doc: bad },
        ifMatch: 1,
      });
      expect(put.status).toBe(400);
      expect(put.body.message).toMatch(/^doc: /);
      const upd = await call('u-engineer', 'PUT', `/library/items/${sh.body.id}`, {
        body: { doc: good },
        ifMatch: 1,
      });
      expect(upd.status).toBe(200);
      expect(upd.body.revision).toBe(2);
      expect(
        (await call('u-engineer', 'DELETE', `/library/items/${sh.body.id}`, { ifMatch: 2 })).status,
      ).toBe(204);
      const events = await app.get(AuditRepository).list({ limit: 200 });
      const mine = events.filter((e) => e.targetId === sh.body.id).map((e) => e.action);
      expect(mine).toEqual(
        expect.arrayContaining(['library_create', 'library_update', 'library_delete']),
      );
    }
    // A mismatching kind: a trend doc is not a valid alarm view and vice versa.
    expect((await post('alarm_view', trend)).status).toBe(400);
    expect((await post('trend', view)).status).toBe(400);
  });

  it('list groups System / Shared / My per user; private items are invisible to others', async () => {
    const op = await call('u-operator', 'GET', '/library?kind=dashboard');
    expect(op.status).toBe(200);
    expect(op.body.system).toHaveLength(12);
    expect(op.body.shared.map((i: { name: string }) => i.name)).toEqual([
      'Admin board',
      'Plant board',
    ]);
    expect(op.body.mine.map((i: { name: string }) => i.name)).toEqual(['My board']);
    expect(op.body.mine[0].doc).toBeUndefined();

    const other = await call('op2', 'GET', '/library');
    expect(other.body.mine).toEqual([]);
    const id = op.body.mine[0].id as string;
    expect((await call('op2', 'GET', `/library/items/${id}`)).status).toBe(404);
    expect((await call('u-operator', 'GET', `/library/items/${id}`)).body.doc.name).toBe(
      'My board',
    );
    expect((await call('u-viewer', 'GET', '/library')).status).toBe(200);
    expect((await call('u-viewer', 'GET', '/library?kind=bogus')).status).toBe(400);
  });

  it('system dashboards: 12 in mockup order, readable, read-only, copyable to My', async () => {
    const list = await call('u-operator', 'GET', '/library?kind=dashboard');
    const sys = list.body.system as {
      id: string;
      name: string;
      folder: string;
      scope: string;
      doc?: unknown;
    }[];
    expect(sys.map((i) => i.id)).toEqual([
      'sys-plant-energy-summary',
      'sys-plant-energy-annual',
      'sys-plant-energy-last30',
      'sys-plant-energy-cost',
      'sys-plant-energy-ranking',
      'sys-plant-energy-heatmaps',
      'sys-plant-energy-sankey',
      'sys-plant-energy-status',
      'sys-operations-live',
      'sys-operations-pq',
      'sys-operations-balance',
      'sys-operations-health',
    ]);
    expect(sys.filter((i) => i.folder === '1 - Plant Energy')).toHaveLength(8);
    expect(sys.filter((i) => i.folder === '2 - Operations')).toHaveLength(4);
    expect(sys.every((i) => i.scope === 'system' && i.doc === undefined)).toBe(true);
    // Other kinds have no system items.
    expect((await call('u-operator', 'GET', '/library?kind=report')).body.system).toEqual([]);

    const id = 'sys-plant-energy-summary';
    const got = await call('u-viewer', 'GET', `/library/items/${id}`);
    expect(got.status).toBe(200);
    expect(got.body.doc.gadgets).toHaveLength(5);
    expect(got.body.doc.layout).toMatchObject({ cols: 3, rows: 2 });

    // Read-only for every role, including admin.
    for (const who of ['u-operator', 'u-engineer', 'u-admin']) {
      const put = await call(who, 'PUT', `/library/items/${id}`, {
        body: { doc: got.body.doc },
        ifMatch: 1,
      });
      expect(put.status).toBe(403);
      const patch = await call(who, 'PATCH', `/library/items/${id}`, {
        body: { name: 'X' },
        ifMatch: 1,
      });
      expect(patch.status).toBe(403);
      expect((await call(who, 'DELETE', `/library/items/${id}`, { ifMatch: 1 })).status).toBe(403);
    }

    // "Copy to My Dashboards" is a normal private save of the same document.
    const copy = await save('u-operator', 'private', 'Copy of Plant Summary', got.body.doc);
    expect(copy.status).toBe(201);
    expect(copy.body).toMatchObject({
      scope: 'private',
      name: 'Copy of Plant Summary',
      revision: 1,
    });
    expect(copy.body.doc.gadgets).toEqual(got.body.doc.gadgets);
    const edited = await call('u-operator', 'PUT', `/library/items/${copy.body.id}`, {
      body: { doc: { ...got.body.doc, name: 'Mine' } },
      ifMatch: 1,
    });
    expect(edited.status).toBe(200);
    expect(
      (await call('u-operator', 'DELETE', `/library/items/${copy.body.id}`, { ifMatch: 2 })).status,
    ).toBe(204);
  });

  it('update needs If-Match (428), checks the revision (409) and bumps it', async () => {
    const id = (await call('u-operator', 'GET', '/library')).body.mine[0].id as string;
    const body = { doc: doc('My board', [gadget('g1')]) };
    expect((await call('u-operator', 'PUT', `/library/items/${id}`, { body })).status).toBe(428);
    expect(
      (await call('u-operator', 'PUT', `/library/items/${id}`, { body, ifMatch: 'x' })).status,
    ).toBe(400);
    const ok = await call('u-operator', 'PUT', `/library/items/${id}`, { body, ifMatch: 1 });
    expect(ok.status).toBe(200);
    expect(ok.body.revision).toBe(2);
    expect(ok.etag).toBe('"2"');
    expect(ok.body.doc.gadgets).toHaveLength(1);

    const stale = await call('u-operator', 'PUT', `/library/items/${id}`, { body, ifMatch: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.details).toEqual({ currentRevision: 2 });
  });

  it('rejects invalid documents (400) without storing them', async () => {
    const id = (await call('u-operator', 'GET', '/library')).body.mine[0].id as string;
    const dup = doc('Dup', [gadget('a'), gadget('a')]);
    const r = await call('u-operator', 'PUT', `/library/items/${id}`, {
      body: { doc: dup },
      ifMatch: 2,
    });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/Duplicate gadget id/);
    expect((await save('u-operator', 'private', 'Bad', { foo: 1 } as never)).status).toBe(400);
    expect((await call('u-operator', 'GET', `/library/items/${id}`)).body.revision).toBe(2);
  });

  it('operator cannot change a shared item; engineer can; rename keeps the doc', async () => {
    const list = (await call('u-operator', 'GET', '/library')).body;
    const sid = list.shared.find((i: { name: string }) => i.name === 'Plant board').id as string;
    const body = { doc: doc('Plant board', [gadget('x')]) };
    expect(
      (await call('u-operator', 'PUT', `/library/items/${sid}`, { body, ifMatch: 1 })).status,
    ).toBe(403);
    expect(
      (
        await call('u-operator', 'PATCH', `/library/items/${sid}`, {
          body: { name: 'Z' },
          ifMatch: 1,
        })
      ).status,
    ).toBe(403);
    expect((await call('u-operator', 'DELETE', `/library/items/${sid}`)).status).toBe(403);
    // Another engineer-level user may edit shared items of someone else.
    const up = await call('u-admin', 'PUT', `/library/items/${sid}`, { body, ifMatch: 1 });
    expect(up.status).toBe(200);
    const rn = await call('u-engineer', 'PATCH', `/library/items/${sid}`, {
      body: { name: 'Plant overview', folder: 'Ops' },
      ifMatch: 2,
    });
    expect(rn.status).toBe(200);
    expect(rn.body).toMatchObject({ name: 'Plant overview', folder: 'Ops', revision: 3 });
    expect(rn.body.doc.gadgets).toHaveLength(1);
    expect(
      (await call('u-engineer', 'PATCH', `/library/items/${sid}`, { body: {}, ifMatch: 3 })).status,
    ).toBe(400);
    const stale = await call('u-engineer', 'PATCH', `/library/items/${sid}`, {
      body: { name: 'Old' },
      ifMatch: 1,
    });
    expect(stale.status).toBe(409);
  });

  it('another operator cannot touch a private item (404); owner deletes; later writes conflict', async () => {
    const id = (await call('u-operator', 'GET', '/library')).body.mine[0].id as string;
    const body = { doc: doc('x') };
    expect((await call('op2', 'PUT', `/library/items/${id}`, { body, ifMatch: 2 })).status).toBe(
      404,
    );
    expect((await call('op2', 'DELETE', `/library/items/${id}`)).status).toBe(404);
    expect(
      (await call('u-operator', 'DELETE', `/library/items/${id}`, { ifMatch: 1 })).status,
    ).toBe(409);
    expect(
      (await call('u-operator', 'DELETE', `/library/items/${id}`, { ifMatch: 2 })).status,
    ).toBe(204);
    expect((await call('u-operator', 'GET', `/library/items/${id}`)).status).toBe(404);
    expect((await call('u-operator', 'GET', '/library')).body.mine).toEqual([]);
    expect((await call('u-operator', 'GET', '/library/items/not-a-uuid')).status).toBe(404);
  });

  it('editing a deleted item is 404', async () => {
    const created = await save('u-engineer', 'shared', 'Race');
    const id = created.body.id as string;
    expect((await call('u-engineer', 'DELETE', `/library/items/${id}`)).status).toBe(204);
    const r = await call('u-admin', 'PUT', `/library/items/${id}`, {
      body: { doc: doc('Race') },
      ifMatch: 1,
    });
    expect(r.status).toBe(404); // the item is gone (soft deleted)
  });

  it('writes are audited', async () => {
    const events = await app.get(AuditRepository).list({ limit: 100 });
    const actions = events.map((e) => e.action);
    for (const a of ['library_create', 'library_update', 'library_rename', 'library_delete']) {
      expect(actions).toContain(a);
    }
    const create = events.find((e) => e.action === 'library_create');
    expect(create).toMatchObject({ targetType: 'library_item', actorName: expect.any(String) });
  });
});

describe('library e2e with AUTH=off', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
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

  it('the dev identity (engineer, no user row) can save to My and Shared', async () => {
    const post = (scope: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/library/items',
        payload: { kind: 'dashboard', scope, name: `Dev ${scope}`, doc: doc('Dev') },
      });
    expect((await post('private')).statusCode).toBe(201);
    expect((await post('shared')).statusCode).toBe(201);
    const list = (await app.inject({ method: 'GET', url: '/api/v1/library' })).json();
    expect(list.mine).toHaveLength(1);
    expect(list.shared).toHaveLength(1);
  });
});
