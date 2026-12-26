import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  CSRF_HEADER,
  CSRF_VALUE,
  ROLES,
  Role,
  SESSION_COOKIE,
  addLabelDays,
} from '@qtech-ems/contracts';
import { createApp } from '../src/app.factory';
import { AuditRepository, SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';

/** Production calendar (F-1) against PostgreSQL: default, effective-dated rules, read-only past, audit. */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
const DAY_NIGHT = [
  { name: 'Day', start: '07:00', lengthMinutes: 720 },
  { name: 'Night', start: '19:00', lengthMinutes: 720 },
];
const URL = '/settings/site/s1/production-calendar';

describe('production calendar e2e (PostgreSQL)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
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

  let today = '';
  let ruleId = '';
  const input = (effectiveFrom: string, dayStart = '07:00', shifts = DAY_NIGHT) => ({
    effectiveFrom,
    dayStart,
    shifts,
  });

  it('requires a session', async () => {
    expect((await call(null, 'GET', URL)).status).toBe(401);
    expect((await call(null, 'POST', URL, input('2099-01-01'))).status).toBe(401);
  });

  it('answers the default rule (06:00, A/B/C) for the site, with today', async () => {
    const r = await call('viewer', 'GET', URL);
    expect(r.status).toBe(200);
    expect(r.body.timeZone).toBe('Asia/Karachi');
    expect(r.body.editable).toBe(true);
    expect(r.body.rules).toHaveLength(1);
    expect(r.body.rules[0]).toMatchObject({
      effectiveFrom: null,
      dayStart: '06:00',
      state: 'current',
    });
    expect(r.body.rules[0].shifts.map((s: { name: string }) => s.name)).toEqual(['A', 'B', 'C']);
    today = r.body.today.label;
    expect(Date.parse(r.body.today.end) - Date.parse(r.body.today.start)).toBe(86_400_000);
    expect((await call('viewer', 'GET', '/settings/site/nope/production-calendar')).status).toBe(
      404,
    );
  });

  it('only an admin may change the calendar', async () => {
    for (const role of ['viewer', 'operator', 'engineer'] as const) {
      expect((await call(role, 'POST', URL, input(addLabelDays(today, 5)))).status).toBe(403);
    }
  });

  it('refuses a rule that starts today or earlier, a bad shape and a bad date', async () => {
    expect((await call('admin', 'POST', URL, input(today))).status).toBe(400);
    expect((await call('admin', 'POST', URL, input(addLabelDays(today, -3)))).status).toBe(400);
    expect((await call('admin', 'POST', URL, input('2099-02-30'))).status).toBe(400);
    const gap = [DAY_NIGHT[0], { name: 'Night', start: '20:00', lengthMinutes: 660 }];
    expect(
      (await call('admin', 'POST', URL, input(addLabelDays(today, 5), '07:00', gap))).status,
    ).toBe(400);
    expect(
      (await call('admin', 'POST', URL, { effectiveFrom: addLabelDays(today, 5) })).status,
    ).toBe(400);
  });

  it('adds a future rule; the old rows stay and the new one is future', async () => {
    const from = addLabelDays(today, 5);
    const r = await call('admin', 'POST', URL, input(from));
    expect(r.status).toBe(201);
    ruleId = r.body.id;
    expect(r.body).toMatchObject({ effectiveFrom: from, dayStart: '07:00', state: 'future' });
    const list = await call('viewer', 'GET', URL);
    expect(list.body.rules.map((x: { state: string }) => x.state)).toEqual(['current', 'future']);
    // today is unchanged
    expect(list.body.today.label).toBe(today);
    expect(list.body.today.dayStart).toBe('06:00');
    expect((await call('admin', 'POST', URL, input(from))).status).toBe(409);
  });

  it('changes and deletes a future rule; the first rule is read-only', async () => {
    const from = addLabelDays(today, 6);
    const put = await call(
      'admin',
      'PUT',
      `${URL}/${ruleId}`,
      input(from, '08:00', [
        { name: 'A', start: '08:00', lengthMinutes: 720 },
        { name: 'B', start: '20:00', lengthMinutes: 720 },
      ]),
    );
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ effectiveFrom: from, dayStart: '08:00' });
    const firstId = (await call('viewer', 'GET', URL)).body.rules[0].id;
    expect((await call('admin', 'PUT', `${URL}/${firstId}`, input(from))).status).toBe(409);
    expect((await call('admin', 'DELETE', `${URL}/${firstId}`)).status).toBe(409);
    expect(
      (await call('admin', 'PUT', `${URL}/00000000-0000-4000-8000-000000000000`, input(from)))
        .status,
    ).toBe(404);
    expect((await call('engineer', 'DELETE', `${URL}/${ruleId}`)).status).toBe(403);
    expect((await call('admin', 'DELETE', `${URL}/${ruleId}`)).status).toBe(204);
    expect((await call('viewer', 'GET', URL)).body.rules).toHaveLength(1);
  });

  it('a rule that has started is read-only', async () => {
    // make a rule start "yesterday" directly in the table (the API never allows it), then try to change it
    const { Client } = await import('pg');
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(
        `INSERT INTO app.production_calendar_rule (id, site_id, effective_from, day_start, shifts, created_at, updated_at)
         VALUES ('11111111-1111-4111-8111-111111111111', 's1', $1::date, '07:00', $2::jsonb, now(), now())`,
        [addLabelDays(today, -1), JSON.stringify(DAY_NIGHT)],
      );
    } finally {
      await c.end();
    }
    const id = '11111111-1111-4111-8111-111111111111';
    const list = await call('viewer', 'GET', URL);
    expect(list.body.rules.map((x: { state: string }) => x.state)).toEqual(['past', 'current']);
    expect((await call('admin', 'PUT', `${URL}/${id}`, input(addLabelDays(today, 9)))).status).toBe(
      409,
    );
    expect((await call('admin', 'DELETE', `${URL}/${id}`)).status).toBe(409);
  });

  it('audits the add, change and delete with old and new values', async () => {
    const audit = await app.get(AuditRepository).list({ limit: 100 });
    const actions = audit.map((a: { action: string }) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'production_calendar_create',
        'production_calendar_update',
        'production_calendar_delete',
      ]),
    );
    const upd = audit.find((a: { action: string }) => a.action === 'production_calendar_update');
    expect(upd?.detail).toMatchObject({
      siteId: 's1',
      before: { dayStart: '07:00' },
      after: { dayStart: '08:00' },
    });
  });

  const EIGHT = [
    { name: 'Day', start: '08:00', lengthMinutes: 720 },
    { name: 'Night', start: '20:00', lengthMinutes: 720 },
  ];

  it('refuses an edit of a rule that was changed meanwhile, and stores nothing', async () => {
    const from = addLabelDays(today, 30);
    const made = await call('admin', 'POST', URL, input(from));
    expect(made.status).toBe(201);
    const url = `${URL}/${made.body.id}`;
    const was = input(from);
    const renamed = DAY_NIGHT.map((s) => ({ ...s, name: `X ${s.name}` }));
    // the other admin renames the shifts
    expect(
      (await call('admin', 'PUT', url, { ...input(from, '07:00', renamed), was })).status,
    ).toBe(200);
    const late = await call('admin', 'PUT', url, { ...input(from, '08:00', EIGHT), was });
    expect(late.status).toBe(409);
    expect(late.body.message).toBe(
      'Someone changed this rule after you opened this window. Nothing was saved. Close it and look again.',
    );
    const stored = (await call('viewer', 'GET', URL)).body.rules.find(
      (r: { id: string }) => r.id === made.body.id,
    );
    expect(stored).toMatchObject({ dayStart: '07:00', shifts: renamed });
  });

  it('refuses an edit when only the day start of what was opened differs', async () => {
    const from = addLabelDays(today, 35);
    const made = await call('admin', 'POST', URL, input(from));
    expect(made.status).toBe(201);
    const url = `${URL}/${made.body.id}`;
    // the same shifts and date: the first shift must start with the day, so no save can change the start alone
    const was = input(from, '06:00');
    const late = await call('admin', 'PUT', url, { ...input(from), was });
    expect(late.status).toBe(409);
  });

  it('two edits of one rule at the same time: one is saved, and the audit holds what it replaced', async () => {
    const from = addLabelDays(today, 40);
    const made = await call('admin', 'POST', URL, input(from));
    const url = `${URL}/${made.body.id}`;
    const named = (n: string) =>
      input(
        from,
        '07:00',
        DAY_NIGHT.map((s) => ({ ...s, name: `${n} ${s.name}` })),
      );
    for (let round = 0, was = input(from); round < 5; round += 1) {
      const both = [named(`A${round}`), named(`B${round}`)];
      const res = await Promise.all(both.map((b) => call('admin', 'PUT', url, { ...b, was })));
      expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
      const audit = await app.get(AuditRepository).list({ limit: 1 });
      expect(audit[0]!.detail).toMatchObject({ before: { shifts: was.shifts } });
      was = both[res.findIndex((r) => r.status === 200)]!;
    }
  });

  it('refuses to delete a rule that was changed meanwhile', async () => {
    const from = addLabelDays(today, 50);
    const made = await call('admin', 'POST', URL, input(from));
    const url = `${URL}/${made.body.id}`;
    const was = input(from);
    expect((await call('admin', 'PUT', url, { ...input(from, '08:00', EIGHT), was })).status).toBe(
      200,
    );
    const late = await call('admin', 'DELETE', url, { was });
    expect(late.status).toBe(409);
    expect(late.body.message).toBe(
      'Someone changed this rule after you opened this page. Nothing was deleted. Check it and try again.',
    );
    expect((await call('admin', 'DELETE', url, { was: input(from, '08:00', EIGHT) })).status).toBe(
      204,
    );
    expect((await call('admin', 'DELETE', url, { was })).status).toBe(404);
  });

  it('two deletes of one rule at the same time: one removes it and is audited, one finds nothing', async () => {
    for (let round = 0; round < 5; round += 1) {
      const from = addLabelDays(today, 60 + round);
      const made = await call('admin', 'POST', URL, input(from));
      const url = `${URL}/${made.body.id}`;
      const res = await Promise.all([1, 2].map(() => call('admin', 'DELETE', url)));
      expect(res.map((r) => r.status).sort()).toEqual([204, 404]);
      const audit = await app.get(AuditRepository).list({ limit: 20 });
      expect(
        audit.filter(
          (a) => a.action === 'production_calendar_delete' && a.targetId === made.body.id,
        ),
      ).toHaveLength(1);
    }
  });
});
