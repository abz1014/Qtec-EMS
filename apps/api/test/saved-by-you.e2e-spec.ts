import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE } from '@qtech-ems/contracts';
import { createApp } from '../src/app.factory';
import { AuditRepository, SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';

/** A save that reaches the API twice: the second answer must let the page say whose version is stored. */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

describe('a repeated save (PostgreSQL)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  const tokens = new Map<string, string>();

  beforeAll(async () => {
    fixture = await createFixture(adminDsn as string);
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
    for (const name of ['first', 'second']) {
      const u = await users.create({
        username: name,
        displayName: name,
        role: 'engineer',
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
      tokens.set(name, token);
    }
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  const call = async (
    who: string,
    method: 'GET' | 'PATCH' | 'PUT',
    url: string,
    body?: unknown,
    ifMatch?: number,
  ) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        [CSRF_HEADER]: CSRF_VALUE,
        cookie: `${SESSION_COOKIE}=${tokens.get(who)}`,
        ...(ifMatch === undefined ? {} : { 'if-match': String(ifMatch) }),
      },
      ...(body === undefined ? {} : { payload: body as object }),
    });
    return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : null) as Body };
  };

  it('alarm rules: the 409 says when the stored version is the caller’s own', async () => {
    const list = await call('first', 'GET', '/alarms/rules?include=all');
    const rule = list.body.rules.find((r: Body) => !r.builtIn);
    expect(rule.revision).toEqual(expect.any(Number));
    const url = `/alarms/rules/${rule.id}`;
    const change = { priority: rule.priority === 'low' ? 'high' : 'low' };
    expect((await call('first', 'PATCH', url, change, rule.revision)).status).toBe(200);

    const again = await call('first', 'PATCH', url, change, rule.revision);
    expect(again.status).toBe(409);
    expect(again.body.details).toEqual({ currentRevision: rule.revision + 1, savedByYou: true });

    const other = await call('second', 'PATCH', url, change, rule.revision);
    expect(other.status).toBe(409);
    expect(other.body.details).toEqual({ currentRevision: rule.revision + 1 });
  });

  it('alarm rules: no savedByYou when somebody else saved and no audit row says so', async () => {
    const list = await call('first', 'GET', '/alarms/rules?include=all');
    const rule = list.body.rules.find((r: Body) => !r.builtIn);
    const url = `/alarms/rules/${rule.id}`;
    const mine = await call('first', 'PATCH', url, { priority: 'high' }, rule.revision);
    expect(mine.status).toBe(200);
    const audit = jest
      .spyOn(app.get(AuditRepository), 'record')
      .mockRejectedValueOnce(new Error('the audit log cannot be written'));
    const theirs = await call('second', 'PATCH', url, { priority: 'low' }, mine.body.revision);
    expect(theirs.status).toBe(200);
    expect(audit).toHaveBeenCalledTimes(1);
    audit.mockRestore();
    // the newest audit row of the rule still carries the first name, with the older version number
    const stale = await call('first', 'PATCH', url, { priority: 'high' }, mine.body.revision);
    expect(stale.status).toBe(409);
    expect(stale.body.details).toEqual({ currentRevision: theirs.body.revision });
  });

  it('alarm rules: a repeated save of parameters is known as the caller’s own', async () => {
    const list = await call('first', 'GET', '/alarms/rules?include=all');
    const rule = list.body.rules.find((r: Body) => !r.builtIn);
    const url = `/alarms/rules/${rule.id}`;
    const change = { raiseDelayS: 30 };
    expect((await call('first', 'PUT', url, change, rule.revision)).status).toBe(200);
    const again = await call('first', 'PUT', url, change, rule.revision);
    expect(again.status).toBe(409);
    expect(again.body.details).toEqual({ currentRevision: rule.revision + 1, savedByYou: true });
  });

  it('hierarchy: the newest revision carries the name of who saved it', async () => {
    const cur = await call('first', 'GET', '/hierarchy?siteId=s1');
    const doc = {
      siteId: 's1',
      nodes: [{ id: 'plant', parentId: null, kind: 'site', name: 'Plant' }],
    };
    const put = await call('first', 'PUT', '/hierarchy?siteId=s1', doc, cur.body.revision);
    expect(put.status).toBe(200);
    expect(
      (await call('first', 'PUT', '/hierarchy?siteId=s1', doc, cur.body.revision)).status,
    ).toBe(409);
    const revisions = await call('first', 'GET', '/hierarchy/revisions?siteId=s1&limit=1');
    expect(revisions.body[0]).toMatchObject({ revision: put.body.revision, createdBy: 'first' });
  });
});
