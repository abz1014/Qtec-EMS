/** The line to the database goes silent in the middle of an account change. */
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE, type Role } from '@qtech-ems/contracts';
import { createApp } from '../src/app.factory';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { PasswordService } from '../src/auth/password.service';
import { Fixture, createFixture } from './db-fixture';
import { lineProxy, type LineProxy } from './tcp-proxy';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const PASSWORD = 'Silent-Line-Pass-7c2a';

describe('the database line goes silent at the audit row of an account change', () => {
  let fixture: Fixture;
  let line: LineProxy;
  let app: NestFastifyApplication;
  let users: UserRepository;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    line = await lineProxy(fixture.dsn);
    app = await createApp(
      {
        databaseUrl: line.dsn,
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'on',
        liveUrl: undefined,
      },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    users = app.get(UserRepository);
  });

  afterAll(async () => {
    await app?.close();
    await line?.close();
    await fixture?.drop();
  });

  it('the change says so, and others can sign in again', async () => {
    const passwordHash = await app.get(PasswordService).hash(PASSWORD);
    const add = (username: string, role: Role) =>
      users.create({ username, displayName: username, role, passwordHash });
    const admin = await add('line-admin', 'admin');
    const target = await add('line-target', 'operator');
    await add('line-other', 'operator');
    await app.get(SessionRepository).create({
      tokenHash: hashToken('line-token'),
      userId: admin.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      ip: null,
      userAgent: null,
    });

    line.silenceAt('INSERT INTO audit_event');
    const change = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${target.id}`,
      headers: { [CSRF_HEADER]: CSRF_VALUE, cookie: `${SESSION_COOKIE}=line-token` },
      payload: { disabled: true, disabledWas: false },
    });
    expect(change.statusCode).toBe(503);
    expect(change.json().message).toBe('Database unavailable');

    // PostgreSQL ends the transaction left behind, and with it the lock that every sign-in needs
    const signIn = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { [CSRF_HEADER]: CSRF_VALUE },
      payload: { username: 'line-other', password: PASSWORD },
    });
    expect(signIn.statusCode).toBe(200);
    expect((await users.findById(target.id))!.disabled).toBe(false);
  }, 90_000);
});
