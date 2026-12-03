import { HierarchyNode, layoutHierarchy } from '@qtech-ems/contracts';
import { AppDbService } from '../src/app-db/app-db.service';
import {
  AppRepositorySet,
  AuditRepository,
  DuplicateError,
  HierarchyRepository,
  SessionRepository,
  SettingsRepository,
  UserRepository,
} from '../src/app-db/app.repositories';
import { MssqlAppDb } from '../src/app-db/mssql-app-db';
import { MssqlAppRepositories } from '../src/app-db/mssql-app.repositories';
import { PgAppRepositories } from '../src/app-db/pg-app.repositories';
import { AppConfig } from '../src/config';
import { createFixture } from './db-fixture';
import { createMssqlFixture } from './mssql-fixture';

/**
 * Repository contract: the same assertions run against every engine. PostgreSQL always runs
 * (DATABASE_URL); SQL Server runs when MSSQL_TEST_URL (sa login, database master) is set, and
 * REQUIRE_MSSQL=1 (api-ci job app-mssql) turns a missing URL into a failure instead of a skip.
 */
const pgAdminDsn = process.env.DATABASE_URL;
if (!pgAdminDsn) throw new Error('DATABASE_URL must be set for e2e tests');
const mssqlAdminDsn = process.env.MSSQL_TEST_URL;
if (!mssqlAdminDsn && process.env.REQUIRE_MSSQL === '1') {
  throw new Error('REQUIRE_MSSQL=1 but MSSQL_TEST_URL is not set');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const NO_USER = '00000000-0000-4000-8000-000000000000';

interface Engine {
  name: string;
  setup: () => Promise<{ repos: AppRepositorySet; teardown: () => Promise<void> }>;
}

const engines: Engine[] = [
  {
    name: 'postgres',
    setup: async () => {
      const fx = await createFixture(pgAdminDsn);
      const db = new AppDbService({ databaseUrl: fx.dsn } as AppConfig);
      return {
        repos: new PgAppRepositories(db),
        teardown: async () => {
          await db.onModuleDestroy();
          await fx.drop();
        },
      };
    },
  },
  ...(mssqlAdminDsn
    ? [
        {
          name: 'mssql',
          setup: async () => {
            const fx = await createMssqlFixture(mssqlAdminDsn);
            const db = new MssqlAppDb(fx.dsn);
            return {
              repos: new MssqlAppRepositories(db),
              teardown: async () => {
                await db.onModuleDestroy();
                await fx.drop();
              },
            };
          },
        },
      ]
    : []),
];

const meter = (id: string, parentId: string, deviceId: string, sortOrder = 0): HierarchyNode =>
  ({ id, parentId, kind: 'meter', name: id, deviceId, isTotal: false, sortOrder }) as HierarchyNode;

describe.each(engines)('app repositories contract: $name', ({ setup }) => {
  let teardown: () => Promise<void>;
  let users: UserRepository;
  let sessions: SessionRepository;
  let settings: SettingsRepository;
  let audit: AuditRepository;
  let hierarchy: HierarchyRepository;

  beforeAll(async () => {
    const s = await setup();
    teardown = s.teardown;
    ({ users, sessions, settings, audit, hierarchy } = s.repos);
  });

  afterAll(async () => {
    await teardown?.();
  });

  it('users: create, find, duplicate, role, disable, password, lockout counters', async () => {
    expect(await users.count()).toBe(0);
    const u = await users.create({
      username: 'alice',
      displayName: 'Ålice Ünï',
      role: 'admin',
      passwordHash: 'h1',
    });
    expect(u.id).toMatch(UUID);
    expect(u).toMatchObject({
      displayName: 'Ålice Ünï',
      role: 'admin',
      disabled: false,
      failedCount: 0,
      lockedUntil: null,
    });
    expect(u.passwordChangedAt).toBeInstanceOf(Date);
    await expect(
      users.create({ username: 'alice', displayName: 'X', role: 'viewer', passwordHash: 'h' }),
    ).rejects.toBeInstanceOf(DuplicateError);
    expect((await users.findByUsername('alice'))?.id).toBe(u.id);
    expect(await users.findByUsername('Alice')).toBeNull(); // case-sensitive (BIN2 parity)
    expect((await users.findById(u.id))?.username).toBe('alice');
    expect(await users.findById(NO_USER)).toBeNull();

    expect(await users.countActiveAdmins()).toBe(1);
    expect(await users.setDisplayName(u.id, 'Alice B.')).toBe(true);
    expect((await users.findById(u.id))?.displayName).toBe('Alice B.');
    expect(await users.setDisplayName(NO_USER, 'x')).toBe(false);
    expect(await users.setRole(u.id, 'viewer')).toBe(true);
    expect(await users.countActiveAdmins()).toBe(0);
    expect(await users.setRole(u.id, 'admin')).toBe(true);
    expect(await users.setDisabled(u.id, true)).toBe(true);
    expect((await users.findById(u.id))?.disabled).toBe(true);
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
    expect(await users.setRole(NO_USER, 'viewer')).toBe(false);
    expect((await users.list()).map((x) => x.username)).toEqual(['alice']);
  });

  it('sessions: create, find, touch, list, delete, revoke, expire; timestamps round-trip', async () => {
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
      userAgent: 'jest ü',
    });
    expect(s.id).toMatch(UUID);
    expect(s.expiresAt.getTime()).toBe(exp.getTime());
    expect(s).toMatchObject({ ip: '127.0.0.1', userAgent: 'jest ü' });
    expect((await sessions.findByTokenHash(HASH_A))?.userId).toBe(u.id);
    expect(await sessions.findByTokenHash(HASH_B)).toBeNull();

    const seen = new Date(Date.UTC(2031, 0, 2, 3, 4, 5, 678));
    const later = new Date(Date.now() + 7200_000);
    expect(await sessions.touch(s.id, seen, later)).toBe(true);
    const t = await sessions.findByTokenHash(HASH_A);
    expect(t?.expiresAt.getTime()).toBe(later.getTime());
    expect(t?.lastSeenAt.toISOString()).toBe('2031-01-02T03:04:05.678Z');
    expect((await sessions.listForUser(u.id, new Date())).map((x) => x.id)).toEqual([s.id]);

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
    expect(await sessions.listForUser(u.id, new Date())).toHaveLength(1);
    expect(await sessions.deleteExpired(new Date())).toBe(1);
    expect(await sessions.deleteForUser(u.id)).toBe(1);
    expect(await sessions.findByTokenHash(HASH_A)).toBeNull();
  });

  it('settings: put inserts then overwrites; JSON round-trips; scalars rejected', async () => {
    expect(await settings.get('s1', 'contract_mdi_kw')).toBeNull();
    const a = await settings.put('s1', 'contract_mdi_kw', { v: 1250.5 });
    expect(a).toMatchObject({ siteId: 's1', key: 'contract_mdi_kw', value: { v: 1250.5 } });
    expect(a.updatedAt).toBeInstanceOf(Date);
    expect((await settings.put('s1', 'contract_mdi_kw', { v: 1300 })).value).toEqual({ v: 1300 });
    for (const bad of [5, 'x', true, null, undefined]) {
      await expect(settings.put('s1', 'bad', bad)).rejects.toThrow(TypeError);
    }
    const rich = { text: 'ünï "q"', list: [1, 2.5, null, { n: true }], nested: { a: [] } };
    await settings.put('s1', 'note', rich);
    await settings.put('s1', 'arr', [1, 'two', { three: 3 }]);
    expect((await settings.list('s1')).map((r) => r.key)).toEqual([
      'arr',
      'contract_mdi_kw',
      'note',
    ]);
    expect((await settings.get('s1', 'note'))?.value).toEqual(rich);
    expect((await settings.get('s1', 'arr'))?.value).toEqual([1, 'two', { three: 3 }]);
    expect(await settings.list('nope')).toEqual([]);
  });

  it('audit: record and page newest first; detail JSON round-trips', async () => {
    for (let i = 1; i <= 3; i++) {
      await audit.record({
        action: `act_${i}`,
        actorId: null,
        actorName: i === 1 ? 'Ünï' : 'system',
        targetType: i === 2 ? 'user' : null,
        targetId: i === 2 ? 'u-1' : null,
        detail: i === 3 ? { n: i, list: [1, { a: 'b' }] } : undefined,
        ip: null,
      });
    }
    const page1 = await audit.list(2);
    expect(page1.map((e) => e.action)).toEqual(['act_3', 'act_2']);
    expect(page1[0].detail).toEqual({ n: 3, list: [1, { a: 'b' }] });
    expect(page1[0].time).toBeInstanceOf(Date);
    expect(page1[1]).toMatchObject({ targetType: 'user', targetId: 'u-1', detail: {} });
    expect(typeof page1[0].id).toBe('string');
    const page2 = await audit.list(2, page1[1].id);
    expect(page2.map((e) => e.action)).toEqual(['act_1']);
    expect(page2[0].actorName).toBe('Ünï');
  });

  it('hierarchy: sites, devices, replace (revision, conflict, no-op), revisions', async () => {
    expect(await hierarchy.siteExists('s1')).toBe(true);
    expect(await hierarchy.siteExists('nope')).toBe(false);
    expect(await hierarchy.listSiteIds()).toEqual(['s1']);
    expect(await hierarchy.listSites()).toEqual([
      { id: 's1', name: expect.any(String), timezone: expect.any(String) },
    ]);
    expect(await hierarchy.listSiteDevices('s1')).toEqual([
      { id: 'empty-1', name: 'No tags', enabled: true },
      { id: 'mtr-10', name: 'Meter 10', enabled: true },
      { id: 'mtr-11', name: 'Meter 11', enabled: false },
    ]);
    expect(await hierarchy.getCurrent('s1')).toEqual({ revision: 0, nodes: [] });

    const build = (extra: HierarchyNode[]): HierarchyNode[] =>
      layoutHierarchy([
        {
          id: 's1',
          parentId: null,
          kind: 'site',
          name: 'Site',
          deviceId: null,
          isTotal: false,
          sortOrder: 0,
        },
        {
          id: 'a1',
          parentId: 's1',
          kind: 'area',
          name: 'Área 1',
          deviceId: null,
          isTotal: false,
          sortOrder: 0,
        },
        ...extra,
      ] as HierarchyNode[]);
    const nodes1 = build([meter('m10', 'a1', 'mtr-10')]);
    const doc1 = { siteId: 's1', nodes: nodes1 };

    expect(await hierarchy.replace('s1', 5, nodes1, doc1, 'f'.repeat(64), 'Ünï')).toEqual({
      kind: 'conflict',
      currentRevision: 0,
    });
    const r1 = await hierarchy.replace('s1', 0, nodes1, doc1, '1'.repeat(64), 'Ünï');
    expect(r1).toMatchObject({ kind: 'ok', changed: true });
    const rev1 = (r1 as { revision: number }).revision;
    expect(rev1).toBeGreaterThan(0);
    const cur1 = await hierarchy.getCurrent('s1');
    expect(cur1.revision).toBe(rev1);
    expect(cur1.nodes.map((n) => n.id)).toEqual(['s1', 'a1', 'm10']);
    expect(cur1.nodes[1].name).toBe('Área 1');
    expect(cur1.nodes[2]).toMatchObject({ deviceId: 'mtr-10', isTotal: false, depth: 2 });

    // same sha at the current revision: nothing written
    expect(await hierarchy.replace('s1', rev1, nodes1, doc1, '1'.repeat(64), 'x')).toEqual({
      kind: 'ok',
      revision: rev1,
      changed: false,
    });

    const nodes2 = build([meter('m11', 'a1', 'mtr-11'), meter('m10b', 's1', 'mtr-10')]);
    const r2 = await hierarchy.replace(
      's1',
      rev1,
      nodes2,
      { siteId: 's1', nodes: nodes2 },
      '2'.repeat(64),
      'bob',
    );
    expect(r2).toMatchObject({ kind: 'ok', changed: true });
    const rev2 = (r2 as { revision: number }).revision;
    expect(rev2).toBeGreaterThan(rev1);
    expect(await hierarchy.replace('s1', rev1, nodes1, doc1, '3'.repeat(64), 'x')).toEqual({
      kind: 'conflict',
      currentRevision: rev2,
    });
    expect((await hierarchy.getCurrent('s1')).nodes.map((n) => n.id).sort()).toEqual([
      'a1',
      'm10b',
      'm11',
      's1',
    ]);

    // a failed replace rolls back completely (duplicate placement of a device violates the unique index)
    const bad = build([meter('x1', 'a1', 'mtr-10'), meter('x2', 'a1', 'mtr-10', 1)]);
    await expect(
      hierarchy.replace('s1', rev2, bad, { siteId: 's1', nodes: bad }, '4'.repeat(64), 'x'),
    ).rejects.toBeTruthy();
    const after = await hierarchy.getCurrent('s1');
    expect(after.revision).toBe(rev2);
    expect(after.nodes.map((n) => n.id).sort()).toEqual(['a1', 'm10b', 'm11', 's1']);

    const list = await hierarchy.listRevisions('s1', 10);
    expect(list.map((r) => r.revision)).toEqual([rev2, rev1]);
    expect(list[0]).toMatchObject({ sha256: '2'.repeat(64), createdBy: 'bob' });
    expect(list[0].createdAt).toBeInstanceOf(Date);
    expect(list[1].createdBy).toBe('Ünï');
    expect((await hierarchy.listRevisions('s1', 10, rev2)).map((r) => r.revision)).toEqual([rev1]);
    expect((await hierarchy.listRevisions('s1', 1)).map((r) => r.revision)).toEqual([rev2]);
    const got = await hierarchy.getRevision('s1', rev1);
    expect(got?.doc).toEqual(JSON.parse(JSON.stringify(doc1)));
    expect(got).toMatchObject({ revision: rev1, sha256: '1'.repeat(64) });
    expect(await hierarchy.getRevision('s1', 999999)).toBeNull();
  });

  it('hierarchy: concurrent saves of one site serialise (one wins, one conflicts)', async () => {
    const cur = await hierarchy.getCurrent('s1');
    const nodes = layoutHierarchy([
      {
        id: 's1',
        parentId: null,
        kind: 'site',
        name: 'Site',
        deviceId: null,
        isTotal: false,
        sortOrder: 0,
      },
    ] as HierarchyNode[]);
    const results = await Promise.all(
      ['5', '6'].map((c) =>
        hierarchy.replace('s1', cur.revision, nodes, { siteId: 's1', nodes, c }, c.repeat(64), 'p'),
      ),
    );
    expect(results.filter((r) => r.kind === 'ok')).toHaveLength(1);
    expect(results.filter((r) => r.kind === 'conflict')).toHaveLength(1);
  });
});
