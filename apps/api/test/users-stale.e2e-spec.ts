import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE, type Role } from '@qtech-ems/contracts';
import { createApp } from '../src/app.factory';
import { UserRepository } from '../src/app-db/app.repositories';
import { PasswordService } from '../src/auth/password.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const PW = 'Correct-Horse-Battery-1';
const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
const STALE =
  'Someone changed this user after you opened this window. Nothing was saved. Close it and look again.';

/** A save from a window that was opened before someone else changed the user. */
describe('user changes made from an out-of-date window e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let users: UserRepository;
  let hash: string;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};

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
    users = app.get(UserRepository);
    hash = await app.get(PasswordService).hash(PW);
    await add('root', 'admin');
    await login('root');
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  const add = async (username: string, role: Role) => {
    const u = await users.create({ username, displayName: username, role, passwordHash: hash });
    ids[username] = u.id;
    return u;
  };
  const login = async (username: string) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: CSRF,
      payload: { username, password: PW },
    });
    const cookie = ([] as string[])
      .concat(res.headers['set-cookie'] as string[])
      .find((x) => x?.startsWith(`${SESSION_COOKIE}=`));
    tokens[username] = (cookie as string).split(';')[0]!.slice(SESSION_COOKIE.length + 1);
  };
  const patch = (username: string, body: object, as = 'root') =>
    app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${ids[username]}`,
      headers: { ...CSRF, cookie: `${SESSION_COOKIE}=${tokens[as]}` },
      payload: body,
    });
  const stored = async (username: string) => {
    const u = (await users.findById(ids[username]!))!;
    return [u.displayName, u.role, u.disabled];
  };
  const lastAudit = async (username: string) => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/audit?action=user_update&targetId=${ids[username]}&limit=1`,
      headers: { cookie: `${SESSION_COOKIE}=${tokens['root']}` },
    });
    return res.json().events[0].detail as Record<string, unknown>;
  };

  it('a window opened before the user was disabled cannot enable it again', async () => {
    await add('ann', 'operator');
    const off = await patch('ann', { disabled: true, disabledWas: false });
    expect(off.statusCode).toBe(200);
    // the other window still shows the account as active, and sends it along with a new name
    const late = await patch('ann', {
      displayName: 'Ann B.',
      disabled: false,
      disabledWas: false,
    });
    expect(late.statusCode).toBe(409);
    expect(late.json().message).toBe(STALE);
    expect(await stored('ann')).toEqual(['ann', 'operator', true]);
    // the name alone is fine, and leaves the account disabled
    expect((await patch('ann', { displayName: 'Ann B.' })).statusCode).toBe(200);
    expect(await stored('ann')).toEqual(['Ann B.', 'operator', true]);
    expect(await lastAudit('ann')).toEqual({
      displayName: 'Ann B.',
      previous: { displayName: 'ann' },
      sessionsRevoked: 0,
    });
  });

  it('nor give back a role that was taken away', async () => {
    await add('eve', 'engineer');
    expect((await patch('eve', { role: 'viewer', roleWas: 'engineer' })).statusCode).toBe(200);
    expect(await lastAudit('eve')).toEqual({
      role: { from: 'engineer', to: 'viewer' },
      previous: { role: 'engineer' },
      sessionsRevoked: 0,
    });
    const late = await patch('eve', { role: 'engineer', roleWas: 'engineer' });
    expect(late.statusCode).toBe(409);
    expect(late.json().message).toBe(STALE);
    expect(await stored('eve')).toEqual(['eve', 'viewer', false]);
  });

  it('role and account state each need the value they were changed from', async () => {
    await add('max', 'operator');
    for (const body of [
      { role: 'viewer' },
      { disabled: true },
      { roleWas: 'operator', displayName: 'M' },
      { disabledWas: false, displayName: 'M' },
    ])
      expect((await patch('max', body)).statusCode).toBe(400);
    expect(await stored('max')).toEqual(['max', 'operator', false]);
  });

  it('two administrators disabling each other at the same time leave one of them', async () => {
    // root stays out of it: only these two administrators exist while they act
    await add('one', 'admin');
    await add('two', 'admin');
    for (let round = 0; round < 5; round += 1) {
      await users.setRole(ids['root']!, 'viewer');
      await users.setDisabled(ids['one']!, false);
      await users.setDisabled(ids['two']!, false);
      await login('one');
      await login('two');
      const body = { disabled: true, disabledWas: false };
      const both = await Promise.all([patch('two', body, 'one'), patch('one', body, 'two')]);
      expect(await users.countActiveAdmins()).toBe(1);
      expect(both.filter((r) => r.statusCode === 200)).toHaveLength(1);
      await users.setRole(ids['root']!, 'admin');
    }
  });

  it('the same for lowering their roles', async () => {
    await users.setDisabled(ids['one']!, false);
    await users.setDisabled(ids['two']!, false);
    for (let round = 0; round < 5; round += 1) {
      await users.setRole(ids['root']!, 'viewer');
      await users.setRole(ids['one']!, 'admin');
      await users.setRole(ids['two']!, 'admin');
      await login('one');
      await login('two');
      const body = { role: 'viewer', roleWas: 'admin' };
      const both = await Promise.all([patch('two', body, 'one'), patch('one', body, 'two')]);
      expect(await users.countActiveAdmins()).toBe(1);
      expect(both.filter((r) => r.statusCode === 200)).toHaveLength(1);
      await users.setRole(ids['root']!, 'admin');
    }
  });

  const OWN = 'You cannot change your own role or disabled flag';
  const takeBack = { role: 'admin', roleWas: 'viewer' };

  it('a request on the own account cannot name another role it was changed from', async () => {
    await add('own', 'admin');
    await login('own');
    const res = await patch('own', takeBack, 'own');
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe(OWN);
  });

  it('nor take the role back while it is being taken away', async () => {
    await login('root');
    await add('low', 'admin');
    for (let round = 0; round < 40; round += 1) {
      await users.setRole(ids['low']!, 'admin');
      await login('low');
      await Promise.all([
        patch('low', { role: 'viewer', roleWas: 'admin' }),
        // sent at slightly different moments, to land on both sides of the other write
        new Promise((done) => setTimeout(done, round % 8)).then(() =>
          patch('low', takeBack, 'low'),
        ),
      ]);
      expect((await users.findById(ids['low']!))!.role).toBe('viewer');
    }
  }, 120_000);

  it('disabling still ends the sessions of that user', async () => {
    await login('root');
    await add('sid', 'viewer');
    await login('sid');
    expect((await patch('sid', { disabled: true, disabledWas: false })).statusCode).toBe(200);
    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: `${SESSION_COOKIE}=${tokens['sid']}` },
    });
    expect(me.statusCode).toBe(401);
  });
});
