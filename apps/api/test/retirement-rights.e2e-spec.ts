import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE } from '@qtech-ems/contracts';
import { createApp } from '../src/app.factory';
import { UserRepository } from '../src/app-db/app.repositories';
import { PasswordService } from '../src/auth/password.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const PW = 'Correct-Horse-Battery-1';
const CSRF = { [CSRF_HEADER]: CSRF_VALUE };

/** Rights and audit rows of /devices/:id/retirement (C-4; owner answers 8 and 87). */
describe('device retirement rights e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  const tokens: Record<string, string> = {};

  const call = (method: string, url: string, role: string, body?: unknown) =>
    app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      headers: { ...CSRF, cookie: `${SESSION_COOKIE}=${tokens[role]}` },
      ...(body !== undefined ? { payload: body as object } : {}),
    });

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
    const users = app.get(UserRepository);
    const hash = await app.get(PasswordService).hash(PW);
    for (const role of ['viewer', 'operator', 'engineer', 'admin'] as const) {
      await users.create({
        username: `u-${role}`,
        displayName: role,
        role,
        passwordHash: hash,
      });
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: CSRF,
        payload: { username: `u-${role}`, password: PW },
      });
      const cookie = ([] as string[])
        .concat(res.headers['set-cookie'] as string[])
        .find((x) => x?.startsWith(`${SESSION_COOKIE}=`));
      tokens[role] = (cookie as string).split(';')[0].slice(SESSION_COOKIE.length + 1);
    }
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  it('only an admin reads the suggestion or writes a date; each write is audited', async () => {
    for (const role of ['viewer', 'operator', 'engineer']) {
      expect((await call('GET', '/devices/mtr-11/retirement', role)).statusCode).toBe(403);
      const put = await call('PUT', '/devices/mtr-11/retirement', role, {
        retiredAt: '2025-03-12T00:00:00Z',
      });
      expect(put.statusCode).toBe(403);
    }
    const get = await call('GET', '/devices/mtr-11/retirement', 'admin');
    expect(get.statusCode).toBe(200);
    expect(get.json()).toEqual({ deviceId: 'mtr-11', lastGoodAt: null });
    const future = new Date(Date.now() + 86_400_000).toISOString();
    for (const [retiredAt, status] of [
      [future, 400],
      ['2025-03-12T00:00:00Z', 200],
      [null, 200],
    ] as const) {
      const res = await call('PUT', '/devices/mtr-11/retirement', 'admin', { retiredAt });
      expect(res.statusCode).toBe(status);
    }
    const audit = await call('GET', '/audit?action=device_retirement_update', 'admin');
    expect(audit.statusCode).toBe(200);
    expect(audit.json().events).toHaveLength(2);
  });
});
