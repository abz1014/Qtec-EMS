import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE, type Role } from '@qtech-ems/contracts';
import { createApp } from '../src/app.factory';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/** A sign-in that was under way while the account was disabled can leave a session behind. */
describe('enabling a user ends the sessions left over e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    app = await createApp(
      {
        databaseUrl: fixture.dsn,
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
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  const user = async (username: string, role: Role) => {
    const u = await app
      .get(UserRepository)
      .create({ username, displayName: username, role, passwordHash: '!' });
    return u.id;
  };
  const session = async (userId: string) => {
    const token = randomBytes(32).toString('base64url');
    await app.get(SessionRepository).create({
      tokenHash: hashToken(token),
      userId,
      expiresAt: new Date(Date.now() + 3_600_000),
      ip: null,
      userAgent: null,
    });
    return { cookie: `${SESSION_COOKIE}=${token}` };
  };

  it('a session made while the user was disabled does not work when enabled again', async () => {
    const admin = await session(await user('boss', 'admin'));
    const id = await user('late', 'viewer');
    await app.get(UserRepository).setDisabled(id, true);
    const left = await session(id);
    const enabled = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${id}`,
      headers: { [CSRF_HEADER]: CSRF_VALUE, ...admin },
      // `disabledWas` is read by the next version of this route and ignored by this one
      payload: { disabled: false, disabledWas: true },
    });
    expect(enabled.statusCode).toBe(200);
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: left });
    expect(me.statusCode).toBe(401);
  });
});
