import { ServiceUnavailableException } from '@nestjs/common';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE, type Role } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { PasswordService } from '../src/auth/password.service';
import { runCli, type CliIo } from '../src/cli/run';
import { LiveRelayService } from '../src/live/live-relay.service';
import { AuthService, hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const PW = 'Correct-Horse-Battery-1';
const NEW_PW = 'Another-Staple-Battery-2';
const RESET_PW = 'Admin-Given-Battery-3';
const WRONG = 'Wrong-Guess-Battery-4';
const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
const NOT_ADMIN = 'Your account no longer has the right to do this. Nothing was saved.';
const NO_AUDIT =
  'The audit log could not be written, so nothing was saved. Tell your administrator.';
const CHANGED =
  'Your account was changed while you were saving, so your password was not changed. Sign in again.';

/**
 * Requests that are under way at the same moment. The order is fixed by holding the account lock in the database, or by
 * holding a password check or hash back, never by timing.
 */
describe('account changes made at the same moment e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let users: UserRepository;
  let sessions: SessionRepository;
  let passwords: PasswordService;
  let db: Client;
  let hash: string;
  let n = 0;
  let ips = 0;
  let root: Session;

  interface Session {
    id: string;
    name: string;
    cookie: string;
  }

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
    sessions = app.get(SessionRepository);
    passwords = app.get(PasswordService);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    hash = await passwords.hash(PW);
    root = await signedIn('admin');
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await db.query('SELECT pg_advisory_unlock_all()');
  });

  afterAll(async () => {
    await db?.end();
    await app?.close();
    await fixture?.drop();
  });

  // ---- helpers ----
  const add = async (role: Role) => {
    const name = `u${++n}-${role}`;
    const u = await users.create({ username: name, displayName: name, role, passwordHash: hash });
    return { id: u.id, name };
  };
  /** A session made straight in the database: no password check, nothing counted. */
  const sessionFor = async (userId: string) => {
    const token = `token-${++n}-${userId}`;
    await sessions.create({
      tokenHash: hashToken(token),
      userId,
      expiresAt: new Date(Date.now() + 3_600_000),
      ip: null,
      userAgent: null,
    });
    return token;
  };
  const signedIn = async (role: Role): Promise<Session> => {
    const u = await add(role);
    return { ...u, cookie: `${SESSION_COOKIE}=${await sessionFor(u.id)}` };
  };
  /** Each request from its own address, so that the address limit is out of the way unless a test wants it. */
  const call = (
    method: 'POST' | 'PATCH' | 'DELETE' | 'GET',
    url: string,
    as: Session | null,
    payload?: object,
    ip = `10.${Math.floor(++ips / 250)}.${ips % 250}.1`,
  ) => {
    const send = app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { ...CSRF, ...(as ? { cookie: as.cookie } : {}) },
      payload,
      remoteAddress: ip,
    });
    // sent now, not when it is first awaited
    return Promise.resolve(send);
  };
  const signIn = (username: string, password = PW) =>
    call('POST', '/auth/login', null, { username, password });
  const patch = (as: Session, id: string, body: object) => call('PATCH', `/users/${id}`, as, body);
  const reset = (as: Session, id: string) =>
    call('POST', `/users/${id}/password`, as, { password: RESET_PW });
  const ownChange = (as: Session, currentPassword = PW, ip?: string) =>
    call('POST', '/auth/password', as, { currentPassword, newPassword: NEW_PW }, ip);
  const DISABLE = { disabled: true, disabledWas: false };
  const DEMOTE = { role: 'viewer', roleWas: 'admin' };

  const stored = async (id: string) => (await users.findById(id))!;
  const sessionCount = async (id: string) => (await sessions.listForUser(id, new Date())).length;
  const passwordIs = async (id: string, password: string) =>
    passwords.verify((await stored(id)).passwordHash, password);

  /** Polls for a state the code under test is certain to reach (or a request that ended without reaching it). */
  const until = async (done: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 1000; i += 1) {
      if (await done()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('the awaited state was not reached');
  };
  const lockAccounts = () =>
    db.query(`SELECT pg_advisory_lock(hashtextextended('app_user_change', 0))`);
  const unlockAccounts = () =>
    db.query(`SELECT pg_advisory_unlock(hashtextextended('app_user_change', 0))`);
  /** Until `count` transactions wait for the account lock, or `request` ended without waiting. */
  const queued = async (count: number, request: Promise<unknown>) => {
    let ended = false;
    void request.finally(() => (ended = true));
    await until(async () => {
      if (ended) return true;
      const r = await db.query(
        `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
           AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
      );
      return r.rows[0].n >= count;
    });
  };

  const cli = (action: string, name: string, errors: string[] = []) => {
    const answers = [NEW_PW, NEW_PW];
    const io: CliIo = {
      out: () => undefined,
      err: (line) => void errors.push(line),
      readPassword: async () => answers.shift() ?? '',
    };
    return runCli(['users', action, name], { DATABASE_URL: fixture.dsn, USERNAME: 'tester' }, io);
  };

  /** Holds calls of the password service back (after the real work) until the test lets them go. */
  const hold = (method: 'verify' | 'hash', which: (args: string[]) => boolean, times = 1) => {
    const real = (passwords[method] as (...a: string[]) => Promise<unknown>).bind(passwords);
    const held: { args: string[]; go: () => void }[] = [];
    let seen = 0;
    jest.spyOn(passwords, method).mockImplementation((async (...args: string[]) => {
      const result = await real(...args);
      if (which(args) && seen < times) {
        seen += 1;
        await new Promise<void>((go) => held.push({ args, go }));
      }
      return result;
    }) as never);
    return {
      held,
      reached: (request?: Promise<unknown>) => {
        let ended = false;
        void request?.finally(() => (ended = true));
        return until(() => ended || held.length > 0);
      },
      release: (only: (args: string[]) => boolean = () => true) => {
        for (let i = held.length - 1; i >= 0; i -= 1)
          if (only(held[i]!.args)) held.splice(i, 1)[0]!.go();
      },
    };
  };

  // ---- 1: the acting person's right, at the write ----
  describe('an administrator whose right is taken away while the request is under way', () => {
    it.each([
      ['demoted', DEMOTE],
      ['disabled', DISABLE],
    ])('%s: the queued change of another account is refused', async (_how, taken) => {
      const other = await signedIn('admin');
      const target = await add('operator');
      await lockAccounts();
      const first = patch(root, other.id, taken);
      await queued(1, first);
      const second = patch(other, target.id, DISABLE);
      await queued(2, second);
      await unlockAccounts();
      expect((await first).statusCode).toBe(200);
      const res = await second;
      expect(res.statusCode).toBe(403);
      expect(res.json().message).toBe(NOT_ADMIN);
      expect((await stored(target.id)).disabled).toBe(false);
    });

    it('a user being created is not created', async () => {
      const other = await signedIn('admin');
      const held = hold('hash', ([p]) => p === RESET_PW);
      const username = `late-${++n}`;
      const create = call('POST', '/users', other, {
        username,
        displayName: username,
        role: 'admin',
        password: RESET_PW,
      });
      await held.reached(create);
      expect((await patch(root, other.id, DEMOTE)).statusCode).toBe(200);
      held.release();
      const res = await create;
      expect(res.statusCode).toBe(403);
      expect(res.json().message).toBe(NOT_ADMIN);
      expect(await users.findByUsername(username)).toBeNull();
    });

    it('a password reset is not saved', async () => {
      const other = await signedIn('admin');
      const target = await add('operator');
      const held = hold('hash', ([p]) => p === RESET_PW);
      const res = reset(other, target.id);
      await held.reached(res);
      expect((await patch(root, other.id, DEMOTE)).statusCode).toBe(200);
      held.release();
      expect((await res).statusCode).toBe(403);
      expect(await passwordIs(target.id, PW)).toBe(true);
    });

    it('sessions are not revoked for them', async () => {
      const other = await signedIn('admin');
      const target = await signedIn('operator');
      await lockAccounts();
      const first = patch(root, other.id, DEMOTE);
      await queued(1, first);
      const second = call('DELETE', `/users/${target.id}/sessions`, other);
      await queued(2, second);
      await unlockAccounts();
      await first;
      expect((await second).statusCode).toBe(403);
      expect(await sessionCount(target.id)).toBe(1);
    });
  });

  // ---- 2: a sign-in under way ----
  describe('a sign-in whose password was checked before the account changed', () => {
    it.each<[string, (u: Session) => Promise<{ statusCode: number }>]>([
      ['an administrator resets the password', (u) => reset(root, u.id)],
      ['the user changes the password', (u) => ownChange(u)],
      ['the user is disabled', (u) => patch(root, u.id, DISABLE)],
      [
        'an administrator revokes the sessions',
        (u) => call('DELETE', `/users/${u.id}/sessions`, root),
      ],
    ])('opens no session when %s meanwhile', async (_what, change) => {
      const u = await signedIn('operator');
      const held = hold('verify', ([, p]) => p === PW);
      const login = signIn(u.name);
      await held.reached(login);
      expect((await change(u)).statusCode).toBeLessThan(300);
      const after = await sessionCount(u.id);
      held.release();
      const res = await login;
      expect(res.statusCode).toBe(401);
      expect(res.json().message).toBe('Invalid username or password');
      expect(await sessionCount(u.id)).toBe(after);
    });

    const held = async () => {
      const u = await signedIn('operator');
      const check = hold('verify', ([, p]) => p === PW);
      const login = signIn(u.name);
      await check.reached(login);
      return { u, check, login };
    };

    it.each<[string, (u: Session) => Promise<unknown>]>([
      [
        'the user is disabled and enabled again',
        async (u) => {
          await patch(root, u.id, DISABLE);
          await patch(root, u.id, { disabled: false, disabledWas: true });
        },
      ],
      [
        'the account is locked',
        (u) => users.recordFailure(u.id, new Date(Date.now() + 600_000), 1),
      ],
      ['only the stored disabled flag is set', (u) => users.setDisabled(u.id, true)],
    ])('opens no session when meanwhile %s', async (_what, change) => {
      const { u, check, login } = await held();
      await change(u);
      const after = await sessionCount(u.id);
      check.release();
      expect((await login).statusCode).toBe(401);
      expect(await sessionCount(u.id)).toBe(after);
    });

    it('waits for the account lock before it opens the session', async () => {
      const u = await add('operator');
      await lockAccounts();
      const login = signIn(u.name);
      let ended = false;
      void login.finally(() => (ended = true));
      await queued(1, login);
      expect(ended).toBe(false);
      expect(await sessionCount(u.id)).toBe(0);
      await unlockAccounts();
      expect((await login).statusCode).toBe(200);
    });

    it('a sign-in that starts after sessions were revoked works', async () => {
      const u = await signedIn('operator');
      await call('DELETE', `/users/${u.id}/sessions`, root);
      expect((await signIn(u.name)).statusCode).toBe(200);
    });
  });

  // ---- 3: the own password change ----
  describe('an own password change that was checked before the account changed', () => {
    const start = async () => {
      const u = await signedIn('operator');
      const held = hold('verify', ([, p]) => p === PW);
      const change = ownChange(u);
      await held.reached(change);
      return { u, held, change };
    };

    it("does not overwrite an administrator's reset", async () => {
      const { u, held, change } = await start();
      expect((await reset(root, u.id)).statusCode).toBe(204);
      held.release();
      const res = await change;
      expect(res.statusCode).toBe(409);
      expect(res.json().message).toBe(CHANGED);
      expect(await passwordIs(u.id, RESET_PW)).toBe(true);
      expect(await sessionCount(u.id)).toBe(0);
    });

    it('saves nothing for a user disabled meanwhile', async () => {
      const { u, held, change } = await start();
      expect((await patch(root, u.id, DISABLE)).statusCode).toBe(200);
      held.release();
      expect((await change).statusCode).toBe(409);
      expect(await passwordIs(u.id, PW)).toBe(true);
      expect(await sessionCount(u.id)).toBe(0);
    });

    it('saves nothing when only the asking session was ended meanwhile', async () => {
      const { u, held, change } = await start();
      const [mine] = await sessions.listForUser(u.id, new Date());
      await sessions.delete(mine!.id);
      held.release();
      expect((await change).statusCode).toBe(409);
      expect(await passwordIs(u.id, PW)).toBe(true);
      expect(await sessionCount(u.id)).toBe(0);
    });

    it('saves nothing when only the stored password changed meanwhile', async () => {
      const { u, held, change } = await start();
      await users.setPassword(u.id, await passwords.hash(RESET_PW));
      held.release();
      expect((await change).statusCode).toBe(409);
      expect(await passwordIs(u.id, RESET_PW)).toBe(true);
      expect(await sessionCount(u.id)).toBe(1);
    });

    it('does not clear a lock set meanwhile', async () => {
      const { u, held, change } = await start();
      await users.recordFailure(u.id, new Date(Date.now() + 600_000), 1);
      held.release();
      expect((await change).statusCode).toBe(409);
      expect((await stored(u.id)).lockedUntil).not.toBeNull();
      expect(await passwordIs(u.id, PW)).toBe(true);
    });
  });

  // ---- 4: guesses at the same moment ----
  describe('the lockout', () => {
    it('checks no more guesses than the limit, however many arrive together', async () => {
      const u = await add('operator');
      const found = jest.spyOn(users, 'findByUsername');
      // checks against the account's own hash only: a locked account is answered with a dummy check
      const held = hold('verify', ([h, p]) => h === hash && p === WRONG, 100);
      let done = 0;
      const all = Array.from({ length: 20 }, () =>
        signIn(u.name, WRONG).finally(() => (done += 1)),
      );
      await until(() => found.mock.calls.length === 20 && held.held.length >= 5);
      await Promise.all(found.mock.results.map((r) => r.value));
      let checked = 0;
      await until(() => {
        checked += held.held.length;
        held.release();
        return done === 20;
      });
      for (const r of await Promise.all(all)) expect(r.statusCode).toBe(401);
      expect(checked).toBe(5);
    });

    it('refuses the right password when the guesses before it locked the account', async () => {
      const u = await add('operator');
      const found = jest.spyOn(users, 'findByUsername');
      const held = hold('verify', ([, p]) => p === WRONG || p === PW, 100);
      const wrong = Array.from({ length: 5 }, () => signIn(u.name, WRONG));
      await until(() => held.held.length === 5);
      const right = signIn(u.name);
      await until(() => found.mock.calls.length === 6);
      await found.mock.results[5]!.value;
      held.release(([, p]) => p === WRONG);
      await Promise.all(wrong);
      let ended = false;
      void right.finally(() => (ended = true));
      await until(() => {
        held.release();
        return ended;
      });
      expect((await right).statusCode).toBe(401);
      expect(await sessionCount(u.id)).toBe(0);
    });

    it('one failure short of the lock, two right sign-ins at once both work', async () => {
      const u = await add('operator');
      for (let i = 0; i < 4; i += 1) await signIn(u.name, WRONG);
      const both = await Promise.all([signIn(u.name), signIn(u.name)]);
      expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
      expect((await stored(u.id)).lockedUntil).toBeNull();
    });

    // a locked or unknown name is answered with one stand-in check; a guess that has to wait must not start it later
    it('starts the stand-in check as soon as a guess has to wait, so a name is not given away', async () => {
      const u = await add('operator');
      const check = hold('verify', ([h, p]) => h === hash && p === WRONG, 100);
      const checks = (own: boolean) =>
        jest
          .mocked(passwords.verify)
          .mock.calls.filter(([h, p]) => p === WRONG && (h === hash) === own).length;
      let done = 0;
      const all = Array.from({ length: 15 }, () =>
        signIn(u.name, WRONG).finally(() => (done += 1)),
      );
      // no real check has ended yet
      await until(() => check.held.length === 5 && checks(false) === 10).catch(() => undefined);
      const standInsStarted = checks(false);
      await until(() => {
        check.release();
        return done === 15;
      });
      for (const r of await Promise.all(all)) expect(r.statusCode).toBe(401);
      expect(standInsStarted).toBe(10);
      expect([checks(true), checks(false)]).toEqual([5, 10]);
    });

    it('counts wrong current passwords for the user, not against the address', async () => {
      const u = await signedIn('operator');
      const colleague = await add('operator');
      const ip = '192.0.2.77';
      for (let i = 0; i < 20; i += 1) expect((await ownChange(u, WRONG, ip)).statusCode).toBe(400);
      const signedInThere = await call(
        'POST',
        '/auth/login',
        null,
        { username: colleague.name, password: PW },
        ip,
      );
      expect(signedInThere.statusCode).toBe(200);
      // the user's own count goes with the user to any address
      const res = await ownChange(u, WRONG, '192.0.2.78');
      expect(res.statusCode).toBe(429);
      expect(res.json().message).toBe('Too many attempts, try again later');
      expect(res.headers['retry-after']).toBe('900');
    });
  });

  it("forgets a user's wrong current passwords after a sign-in with the right one", async () => {
    const u = await signedIn('operator');
    for (let i = 0; i < 20; i += 1) await ownChange(u, WRONG);
    expect((await ownChange(u)).statusCode).toBe(429);
    expect((await reset(root, u.id)).statusCode).toBe(204);
    const res = await signIn(u.name, RESET_PW);
    expect(res.statusCode).toBe(200);
    const cookie = String(res.headers['set-cookie']).split(';')[0]!;
    expect((await ownChange({ ...u, cookie }, RESET_PW)).statusCode).toBe(204);
  });

  // ---- the turn at the lockout ----
  it.each(['sign-in', 'own password change'])(
    'a password check that fails with an error gives its turn back: %s',
    async (what) => {
      const u = await signedIn('operator');
      const attempt = () => (what === 'sign-in' ? signIn(u.name) : ownChange(u));
      const broken = jest.spyOn(passwords, 'verify').mockRejectedValue(new Error('no memory'));
      for (let i = 0; i < 5; i += 1) expect((await attempt()).statusCode).toBe(500);
      broken.mockRestore();
      const last = attempt();
      let ended = false;
      void last.finally(() => (ended = true));
      await until(() => ended);
      expect((await last).statusCode).toBeLessThan(300);
    },
  );

  it("a right current password forgets the user's wrong ones", async () => {
    const u = await signedIn('operator');
    for (let i = 0; i < 19; i += 1) await ownChange(u, WRONG);
    await users.recordSuccess(u.id); // the account lock only: the count of the last 15 minutes stays
    const right = await ownChange(u);
    expect(right.statusCode).toBe(204);
    const cookie = String(right.headers['set-cookie']).split(';')[0]!;
    expect((await ownChange({ ...u, cookie }, WRONG)).statusCode).toBe(400);
  });

  it('clearing a lock that has run out leaves one set meanwhile', async () => {
    const u = await add('operator');
    await users.recordFailure(u.id, new Date(Date.now() + 600_000), 1);
    await users.clearExpiredLock(u.id, new Date());
    expect((await stored(u.id)).lockedUntil).not.toBeNull();
  });

  it('answers a saved change although the account cannot be read afterwards', async () => {
    const u = await signedIn('operator');
    const real = users.applyChange.bind(users);
    jest.spyOn(users, 'applyChange').mockImplementation(async (...args) => {
      const saved = await real(...args);
      jest.spyOn(users, 'findById').mockRejectedValue(new Error('read failed'));
      return saved;
    });
    const res = await patch(root, u.id, DISABLE);
    expect(res.statusCode).toBe(200);
    expect(res.json().disabled).toBe(true);
  });

  it('says that the database is busy when the account lock does not come free', async () => {
    const u = await signedIn('operator');
    await lockAccounts();
    const [change, login] = await Promise.all([patch(root, u.id, DISABLE), signIn(u.name)]);
    await unlockAccounts();
    expect([change.statusCode, change.json().message]).toEqual([
      503,
      'The database is busy, nothing was saved.',
    ]);
    expect([login.statusCode, login.json().message]).toEqual([
      503,
      'The database is busy. Try to sign in again.',
    ]);
    expect((await stored(u.id)).disabled).toBe(false);
  }, 30_000);

  // ---- 5 ----
  it('records wrong guesses in the own password change, and the lock they cause', async () => {
    const u = await signedIn('operator');
    for (let i = 0; i < 6; i += 1) expect((await ownChange(u, WRONG)).statusCode).toBe(400);
    const rows = (
      await db.query(
        `SELECT action, detail FROM app.audit_event WHERE target_id = $1 ORDER BY id`,
        [u.id],
      )
    ).rows;
    expect(rows.map((r) => r.action)).toEqual([
      'login_fail',
      'login_fail',
      'login_fail',
      'login_fail',
      'login_locked',
      'login_locked',
    ]);
    for (const r of rows) expect(r.detail.via).toBe('password_change');
    expect(JSON.stringify(rows)).not.toContain(WRONG);
  });

  // ---- 6 ----
  describe('when the audit row cannot be written', () => {
    beforeAll(async () => {
      await db.query(
        `CREATE FUNCTION app.test_refuse_audit() RETURNS trigger LANGUAGE plpgsql AS
           $$ BEGIN RAISE EXCEPTION 'no audit'; END $$`,
      );
    });
    beforeEach(async () => {
      await db.query(
        `CREATE TRIGGER test_refuse_audit BEFORE INSERT ON app.audit_event
           FOR EACH ROW WHEN (NEW.action <> 'login_ok') EXECUTE FUNCTION app.test_refuse_audit()`,
      );
    });
    afterEach(async () => {
      await db.query('DROP TRIGGER test_refuse_audit ON app.audit_event');
    });

    it('a new user is not created, and the reason is told', async () => {
      const username = `unlogged-${++n}`;
      const res = await call('POST', '/users', root, {
        username,
        displayName: username,
        role: 'viewer',
        password: RESET_PW,
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().message).toBe(NO_AUDIT);
      expect(await users.findByUsername(username)).toBeNull();
    });

    it.each(['set-password', 'unlock'])('the command line says the same: %s', async (action) => {
      const u = await add('operator');
      const errors: string[] = [];
      expect(await cli(action, u.name, errors)).toBe(1);
      expect(errors).toEqual([NO_AUDIT]);
      expect(await passwordIs(u.id, PW)).toBe(true);
    });

    it.each<[string, (id: string) => ReturnType<typeof reset>]>([
      ['a role change', (id) => patch(root, id, { role: 'viewer', roleWas: 'operator' })],
      ['disabling', (id) => patch(root, id, DISABLE)],
      ['a password reset', (id) => reset(root, id)],
      ['ending the sessions', (id) => call('DELETE', `/users/${id}/sessions`, root)],
    ])('%s changes nothing and ends no session', async (_what, change) => {
      const u = await signedIn('operator');
      const res = await change(u.id);
      expect(res.statusCode).toBe(503);
      expect(res.json().message).toBe(NO_AUDIT);
      const now = await stored(u.id);
      expect([now.role, now.disabled]).toEqual(['operator', false]);
      expect(await passwordIs(u.id, PW)).toBe(true);
      expect(await sessionCount(u.id)).toBe(1);
    });
  });

  // ---- 8 ----
  describe('an open live stream', () => {
    it.each<[string, (id: string) => Promise<{ statusCode: number }>]>([
      ['disabled', (id) => patch(root, id, DISABLE)],
      ['given a new password', (id) => reset(root, id)],
      ['signed out by an administrator', (id) => call('DELETE', `/users/${id}/sessions`, root)],
    ])('is closed at once when the user is %s', async (_what, change) => {
      const u = await signedIn('viewer');
      const close = jest.fn();
      const token = u.cookie.slice(SESSION_COOKIE.length + 1);
      app
        .get(LiveRelayService)
        .subscribe({ sessionHash: hashToken(token), send: () => true, close });
      expect((await change(u.id)).statusCode).toBeLessThan(300);
      expect(close).toHaveBeenCalled();
    });
  });

  // the sign-in that the database was too busy for: the password was right
  it('does not count a right password against the address when the session cannot be opened', async () => {
    const u = await add('operator');
    const ip = '192.0.2.90';
    const login = (password: string) =>
      call('POST', '/auth/login', null, { username: u.name, password }, ip);
    const busy = jest
      .spyOn(users, 'openSession')
      .mockRejectedValue(new ServiceUnavailableException('The database is busy.'));
    for (let i = 0; i < 25; i += 1) expect((await login(PW)).statusCode).toBe(503);
    busy.mockRestore();
    expect((await login(PW)).statusCode).toBe(200);
  });

  const signInFrom = (ip: string) => (username: string, password: string) =>
    call('POST', '/auth/login', null, { username, password }, ip);

  it('still counts wrong passwords against the address', async () => {
    const login = signInFrom('192.0.2.91');
    for (let i = 0; i < 5; i += 1) {
      const known = await add('viewer');
      for (let j = 0; j < 4; j += 1) await login(known.name, WRONG);
    }
    const u = await add('operator');
    const res = await login(u.name, PW);
    expect([res.statusCode, res.json().message]).toEqual([
      401,
      'Too many attempts, try again later',
    ]);
    expect(await sessionCount(u.id)).toBe(0);
  });

  it('counts names the database cannot store like unknown names', async () => {
    const login = signInFrom('192.0.2.93');
    const u = await add('operator');
    const odd = `${u.name}\u0000`;
    for (let i = 0; i < 20; i += 1) expect((await login(odd, WRONG)).statusCode).toBe(401);
    for (let i = 0; i < 5; i += 1) await login(odd, WRONG);
    const res = await login(u.name, PW);
    expect([res.statusCode, res.json().message]).toEqual([
      401,
      'Too many attempts, try again later',
    ]);
  });

  it('gives back only the attempt that met an unreachable database before the password was checked', async () => {
    const login = signInFrom('192.0.2.92');
    const u = await add('operator');
    for (let i = 0; i < 19; i += 1) await login(`nobody-a${i}`, WRONG);
    const away = jest.spyOn(users, 'findByUsername').mockRejectedValue(new Error('away'));
    for (let i = 0; i < 25; i += 1) expect((await login(u.name, PW)).statusCode).toBe(500);
    away.mockRestore();
    const locked = jest.spyOn(users, 'findById').mockRejectedValue(new Error('away'));
    for (let i = 0; i < 25; i += 1) expect((await login(u.name, PW)).statusCode).toBe(500);
    locked.mockRestore();
    // the nineteen wrong ones still count: one more, and the address has used them all
    await login('nobody-last', WRONG);
    expect((await login(u.name, PW)).statusCode).toBe(401);
  });

  describe('open live views after a change of the own sessions', () => {
    const view = (cookie: string) => {
      const close = jest.fn();
      const sessionHash = hashToken(cookie.slice(SESSION_COOKIE.length + 1));
      app.get(LiveRelayService).subscribe({ sessionHash, send: () => true, close });
      return close;
    };
    const another = async (userId: string) => `${SESSION_COOKIE}=${await sessionFor(userId)}`;

    const me = (cookie: string) =>
      app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    const closed = (...views: jest.Mock[]) =>
      until(() => views.every((v) => v.mock.calls.length > 0));

    it('own password change: the asking view stays until the new session is used', async () => {
      const u = await signedIn('operator');
      const mine = view(u.cookie);
      const other = view(await another(u.id));
      const res = await ownChange(u);
      expect(res.statusCode).toBe(204);
      await closed(other);
      await new Promise((r) => setTimeout(r, 1_500)); // a slow answer: no time limit closes it
      // however late the answer arrives, the browser still has its view until it asks with the new cookie
      expect(mine).not.toHaveBeenCalled();
      expect((await me(String(res.headers['set-cookie']).split(';')[0]!)).statusCode).toBe(200);
      await closed(mine);
    });

    it('the password answer does not wait for the open views to be checked', async () => {
      const u = await signedIn('operator');
      view(await another(u.id));
      jest.spyOn(app.get(AuthService), 'isValid').mockReturnValue(new Promise(() => undefined));
      let ended = false;
      const change = ownChange(u).finally(() => (ended = true));
      await until(() => ended);
      expect((await change).statusCode).toBe(204);
    });

    it('a failure in what follows the first use does not break the request', async () => {
      const u = await signedIn('operator');
      const fn = jest.fn(() => {
        throw new Error('no');
      });
      app.get(AuthService).onFirstUse(u.cookie.slice(SESSION_COOKIE.length + 1), fn);
      expect((await me(u.cookie)).statusCode).toBe(200);
      expect((await me(u.cookie)).statusCode).toBe(200);
      expect(fn).toHaveBeenCalledTimes(1);
    });

    it('signing out closes the views of every tab of that session, and no other', async () => {
      const u = await signedIn('operator');
      const [first, second] = [view(u.cookie), view(u.cookie)];
      const elsewhere = view(await another(u.id));
      expect((await call('POST', '/auth/logout', u)).statusCode).toBe(204);
      await closed(first, second);
      expect(elsewhere).not.toHaveBeenCalled();
    });

    it('ending one of the own sessions closes its views only', async () => {
      const u = await signedIn('operator');
      const otherCookie = await another(u.id);
      const [mine, other, third] = [u.cookie, otherCookie, await another(u.id)].map(view);
      const ended = await sessions.findByTokenHash(
        hashToken(otherCookie.slice(SESSION_COOKIE.length + 1)),
      );
      expect((await call('DELETE', `/auth/sessions/${ended!.id}`, u)).statusCode).toBe(204);
      await closed(other);
      expect(mine).not.toHaveBeenCalled();
      expect(third).not.toHaveBeenCalled();
    });
  });

  // ---- 9 ----
  describe('the command line', () => {
    it.each(['set-password', 'unlock'])('%s waits for the account lock', async (action) => {
      const u = await add('operator');
      await lockAccounts();
      const run = cli(action, u.name);
      let ended = false;
      void run.finally(() => (ended = true));
      await queued(1, run);
      expect(ended).toBe(false);
      await unlockAccounts();
      expect(await run).toBe(0);
    });
  });
});
