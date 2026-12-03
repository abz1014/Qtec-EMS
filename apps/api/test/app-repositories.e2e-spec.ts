import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createApp } from '../src/app.factory';
import {
  AuditRepository,
  DuplicateError,
  SessionRepository,
  SettingsRepository,
  UserRepository,
} from '../src/app-db/app.repositories';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

describe('app repositories e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let users: UserRepository;
  let sessions: SessionRepository;
  let settings: SettingsRepository;
  let audit: AuditRepository;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    users = app.get(UserRepository);
    sessions = app.get(SessionRepository);
    settings = app.get(SettingsRepository);
    audit = app.get(AuditRepository);
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  it('users: create, find, duplicate, role, disable, password, lockout counters', async () => {
    expect(await users.count()).toBe(0);
    const u = await users.create({
      username: 'alice',
      displayName: 'Alice',
      role: 'admin',
      passwordHash: 'h1',
    });
    expect(u.id).toMatch(UUID);
    expect(u).toMatchObject({ role: 'admin', disabled: false, failedCount: 0, lockedUntil: null });
    await expect(
      users.create({ username: 'alice', displayName: 'X', role: 'viewer', passwordHash: 'h' }),
    ).rejects.toBeInstanceOf(DuplicateError);
    expect((await users.findByUsername('alice'))?.id).toBe(u.id);
    expect(await users.findByUsername('Alice')).toBeNull(); // case-sensitive (BIN2 parity)
    expect((await users.findById(u.id))?.username).toBe('alice');
    expect(await users.findById('00000000-0000-4000-8000-000000000000')).toBeNull();

    expect(await users.countActiveAdmins()).toBe(1);
    expect(await users.setRole(u.id, 'viewer')).toBe(true);
    expect(await users.countActiveAdmins()).toBe(0);
    expect(await users.setRole(u.id, 'admin')).toBe(true);
    expect(await users.setDisabled(u.id, true)).toBe(true);
    expect(await users.countActiveAdmins()).toBe(0);
    await users.setDisabled(u.id, false);

    const lock = new Date(Date.now() + 15 * 60_000);
    expect(await users.recordFailure(u.id, null)).toBe(1);
    expect(await users.recordFailure(u.id, lock)).toBe(2);
    const locked = await users.findById(u.id);
    expect(locked?.failedCount).toBe(2);
    expect(locked?.lockedUntil?.getTime()).toBe(lock.getTime());
    await users.recordSuccess(u.id);
    expect(await users.findById(u.id)).toMatchObject({ failedCount: 0, lockedUntil: null });

    await users.recordFailure(u.id, lock);
    expect(await users.setPassword(u.id, 'h2')).toBe(true);
    expect(await users.findById(u.id)).toMatchObject({
      passwordHash: 'h2',
      failedCount: 0,
      lockedUntil: null,
    });
    expect(await users.setRole('00000000-0000-4000-8000-000000000000', 'viewer')).toBe(false);
    expect((await users.list()).map((x) => x.username)).toEqual(['alice']);
  });

  it('sessions: create, find, touch, delete, revoke, expire', async () => {
    const u = await users.create({
      username: 'bob',
      displayName: 'Bob',
      role: 'operator',
      passwordHash: 'h',
    });
    const exp = new Date(Date.now() + 3600_000);
    const s = await sessions.create({
      tokenHash: HASH_A,
      userId: u.id,
      expiresAt: exp,
      ip: '127.0.0.1',
      userAgent: 'jest',
    });
    expect(s.id).toMatch(UUID);
    expect((await sessions.findByTokenHash(HASH_A))?.userId).toBe(u.id);
    expect(await sessions.findByTokenHash(HASH_B)).toBeNull();

    const later = new Date(Date.now() + 7200_000);
    expect(await sessions.touch(s.id, new Date(), later)).toBe(true);
    expect((await sessions.findByTokenHash(HASH_A))?.expiresAt.getTime()).toBe(later.getTime());

    expect(await sessions.delete(s.id)).toBe(true);
    expect(await sessions.delete(s.id)).toBe(false);

    await sessions.create({
      tokenHash: HASH_A,
      userId: u.id,
      expiresAt: exp,
      ip: null,
      userAgent: null,
    });
    await sessions.create({
      tokenHash: HASH_B,
      userId: u.id,
      expiresAt: new Date(Date.now() - 1000),
      ip: null,
      userAgent: null,
    });
    expect(await sessions.deleteExpired(new Date())).toBe(1);
    expect(await sessions.deleteForUser(u.id)).toBe(1);
    expect(await sessions.findByTokenHash(HASH_A)).toBeNull();
  });

  it('settings: put inserts then overwrites; JSON values round-trip; list', async () => {
    expect(await settings.get('s1', 'contract_mdi_kw')).toBeNull();
    const a = await settings.put('s1', 'contract_mdi_kw', { v: 1250.5 });
    expect(a).toMatchObject({ siteId: 's1', key: 'contract_mdi_kw', value: { v: 1250.5 } });
    const b = await settings.put('s1', 'contract_mdi_kw', { v: 1300 });
    expect(b.value).toEqual({ v: 1300 });
    await expect(settings.put('s1', 'bad', 5)).rejects.toThrow(TypeError);
    await settings.put('s1', 'note', { text: 'x', list: [1, 2] });
    expect((await settings.list('s1')).map((r) => r.key)).toEqual(['contract_mdi_kw', 'note']);
    expect((await settings.get('s1', 'note'))?.value).toEqual({ text: 'x', list: [1, 2] });
    expect(await settings.list('nope')).toEqual([]);
  });

  it('audit: record and page newest first', async () => {
    for (let i = 1; i <= 3; i++) {
      await audit.record({
        action: `act_${i}`,
        actorId: null,
        actorName: 'system',
        targetType: i === 2 ? 'user' : null,
        targetId: i === 2 ? 'u-1' : null,
        detail: i === 3 ? { n: i } : undefined,
        ip: null,
      });
    }
    const page1 = await audit.list(2);
    expect(page1.map((e) => e.action)).toEqual(['act_3', 'act_2']);
    expect(page1[0].detail).toEqual({ n: 3 });
    expect(page1[1]).toMatchObject({ targetType: 'user', targetId: 'u-1', detail: {} });
    const page2 = await audit.list(2, page1[1].id);
    expect(page2.map((e) => e.action)).toEqual(['act_1']);
  });

  it('guard: AUTH=on denies non-public routes, /health stays public', async () => {
    const on = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'on' },
      false,
    );
    await on.init();
    await on.getHttpAdapter().getInstance().ready();
    try {
      expect((await on.inject({ method: 'GET', url: '/api/v1/devices' })).statusCode).toBe(401);
      expect((await on.inject({ method: 'GET', url: '/api/v1/health' })).statusCode).toBe(200);
    } finally {
      await on.close();
    }
  });
});
