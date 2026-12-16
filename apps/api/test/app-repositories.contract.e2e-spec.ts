import { HierarchyNode, layoutHierarchy } from '@qtech-ems/contracts';
import { AppDbService } from '../src/app-db/app-db.service';
import {
  AlarmRepository,
  AppRepositorySet,
  AuditRepository,
  DuplicateError,
  HierarchyRepository,
  LibraryRepository,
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
  setup: () => Promise<{
    repos: AppRepositorySet;
    /** Sets the event time of every audit row with this action (raw SQL; time is not settable via record). */
    setAuditTime: (action: string, iso: string) => Promise<void>;
    teardown: () => Promise<void>;
  }>;
}

const engines: Engine[] = [
  {
    name: 'postgres',
    setup: async () => {
      const fx = await createFixture(pgAdminDsn);
      const db = new AppDbService({ databaseUrl: fx.dsn } as AppConfig);
      return {
        repos: new PgAppRepositories(db),
        setAuditTime: async (action, iso) => {
          await db.execute('UPDATE audit_event SET time = $2::timestamptz WHERE action = $1', [
            action,
            iso,
          ]);
        },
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
              setAuditTime: async (action: string, iso: string) => {
                await db.execute('UPDATE app.audit_event SET [time] = @p2 WHERE action = @p1', [
                  action,
                  new Date(iso),
                ]);
              },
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

describe.each(engines)('app repositories contract: $name', ({ name, setup }) => {
  let teardown: () => Promise<void>;
  let setAuditTime: (action: string, iso: string) => Promise<void>;
  let users: UserRepository;
  let sessions: SessionRepository;
  let settings: SettingsRepository;
  let audit: AuditRepository;
  let hierarchy: HierarchyRepository;
  let library: LibraryRepository;
  let alarms: AlarmRepository;

  beforeAll(async () => {
    const s = await setup();
    teardown = s.teardown;
    setAuditTime = s.setAuditTime;
    ({ users, sessions, settings, audit, hierarchy, library, alarms } = s.repos);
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
    const page1 = await audit.list({ limit: 2 });
    expect(page1.map((e) => e.action)).toEqual(['act_3', 'act_2']);
    expect(page1[0].detail).toEqual({ n: 3, list: [1, { a: 'b' }] });
    expect(page1[0].time).toBeInstanceOf(Date);
    expect(page1[1]).toMatchObject({ targetType: 'user', targetId: 'u-1', detail: {} });
    expect(typeof page1[0].id).toBe('string');
    const page2 = await audit.list({ limit: 2, beforeId: page1[1].id });
    expect(page2.map((e) => e.action)).toEqual(['act_1']);
    expect(page2[0].actorName).toBe('Ünï');
  });

  it('audit: every filter, combined filters and stable keyset', async () => {
    const t0 = Date.now();
    const rows = [
      { action: 'flt_a', actorName: 'Ünï-flt', targetType: 'user', targetId: 'u-9' },
      { action: 'flt_b', actorName: 'system', targetType: 'user', targetId: 'u-8' },
      { action: 'flt_c', actorName: 'system', targetType: 'alarm', targetId: 'a-1' },
      { action: 'flt_a', actorName: 'system', targetType: null, targetId: null },
    ];
    for (const r of rows) await audit.record({ ...r, actorId: null, ip: null });
    const tag = (rs: { action: string }[]) => rs.map((r) => r.action);
    const base = { limit: 50 };
    expect(tag(await audit.list({ ...base, actions: ['flt_a'] }))).toEqual(['flt_a', 'flt_a']);
    expect(tag(await audit.list({ ...base, actions: ['flt_b', 'flt_c'] }))).toEqual([
      'flt_c',
      'flt_b',
    ]);
    expect(await audit.list({ ...base, actions: ['no_such_action'] })).toEqual([]);
    expect(tag(await audit.list({ ...base, actions: [], targetType: 'alarm' }))).toEqual(['flt_c']);
    expect(tag(await audit.list({ ...base, actor: 'Ünï-flt' }))).toEqual(['flt_a']);
    expect(
      tag(await audit.list({ ...base, actor: 'system', actions: ['flt_a', 'flt_b'] })),
    ).toEqual(['flt_a', 'flt_b']);
    expect(tag(await audit.list({ ...base, targetType: 'user', targetId: 'u-8' }))).toEqual([
      'flt_b',
    ]);
    const future = new Date(t0 + 3_600_000);
    const past = new Date(t0 - 60_000);
    expect(await audit.list({ ...base, actions: ['flt_a'], from: future })).toEqual([]);
    expect(await audit.list({ ...base, actions: ['flt_a'], from: past, to: future })).toHaveLength(
      2,
    );
    expect(await audit.list({ ...base, actions: ['flt_a'], to: past })).toEqual([]);
    // keyset: pages of one, no gap and no repeat
    const seen: string[] = [];
    let before: string | undefined;
    for (let i = 0; i < 4; i++) {
      const p = await audit.list({
        limit: 1,
        beforeId: before,
        actions: ['flt_a', 'flt_b', 'flt_c'],
      });
      expect(p).toHaveLength(1);
      seen.push(p[0].id);
      before = p[0].id;
    }
    expect(new Set(seen).size).toBe(4);
    expect(seen.map(Number)).toEqual([...seen.map(Number)].sort((a, b) => b - a));
  });

  it('audit: orders by event time, not insertion id, and pages by (time, id)', async () => {
    // Ids ascend a < b < c < d; times: a newest, c and d tie, b oldest (a restored dump).
    const act = (n: string) => `ord_${n}`;
    for (const n of ['a', 'b', 'c', 'd']) {
      await audit.record({
        action: act(n),
        actorId: null,
        actorName: 'ord',
        targetType: null,
        targetId: null,
        ip: null,
      });
    }
    await setAuditTime(act('a'), '2026-12-09T10:00:00.000Z');
    await setAuditTime(act('b'), '2026-12-03T08:00:00.000Z');
    await setAuditTime(act('c'), '2026-12-05T08:00:00.000Z');
    await setAuditTime(act('d'), '2026-12-05T08:00:00.000Z');
    const base = { actor: 'ord' };
    const names = (rs: { action: string }[]) => rs.map((r) => r.action);
    const all = await audit.list({ ...base, limit: 10 });
    expect(names(all)).toEqual(['ord_a', 'ord_d', 'ord_c', 'ord_b']);
    // two-page walk, then a page-of-one walk across the tie: no gap, no repeat
    const p1 = await audit.list({ ...base, limit: 2 });
    const p2 = await audit.list({ ...base, limit: 2, beforeId: p1[1].id });
    expect(names(p1)).toEqual(['ord_a', 'ord_d']);
    expect(names(p2)).toEqual(['ord_c', 'ord_b']);
    expect(await audit.list({ ...base, limit: 2, beforeId: p2[1].id })).toEqual([]);
    const seen: string[] = [];
    let before: string | undefined;
    for (let i = 0; i < 4; i++) {
      const p = await audit.list({ ...base, limit: 1, beforeId: before });
      expect(p).toHaveLength(1);
      seen.push(p[0].action);
      before = p[0].id;
    }
    expect(seen).toEqual(['ord_a', 'ord_d', 'ord_c', 'ord_b']);
  });

  it('hierarchy: sites, devices, replace (revision, conflict, no-op), revisions', async () => {
    expect(await hierarchy.siteExists('s1')).toBe(true);
    expect(await hierarchy.siteExists('nope')).toBe(false);
    expect(await hierarchy.listSiteIds()).toEqual(['s1']);
    expect(await hierarchy.listSites()).toEqual([
      { id: 's1', name: expect.any(String), timezone: expect.any(String) },
    ]);
    // PostgreSQL keeps retirement dates (null = none); SQL Server is frozen at 15 and leaves `retiredAt` out
    const dates = name === 'mssql' ? {} : { retiredAt: null };
    expect(await hierarchy.listSiteDevices('s1')).toEqual([
      { id: 'empty-1', name: 'No tags', enabled: true, ...dates },
      { id: 'mtr-10', name: 'Meter 10', enabled: true, ...dates },
      { id: 'mtr-11', name: 'Meter 11', enabled: false, ...dates },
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

  it('library: create, list visibility, revision compare-and-set, rename, soft delete', async () => {
    const mk = (username: string, displayName: string) =>
      users.create({ username, displayName, role: 'operator', passwordHash: 'h' });
    const [ann, bob] = [await mk('lib-ann', 'Ann Ünï'), await mk('lib-bob', 'Bob')];
    const doc = { id: 'd1', name: 'Plant', schemaVersion: 1, gadgets: [], note: 'Ünï ✓' };
    const base = { kind: 'dashboard' as const, siteId: 's1', folder: '', doc, schemaVersion: 1 };

    const priv = await library.create({
      ...base,
      scope: 'private',
      ownerId: ann.id,
      name: 'b mine',
    });
    expect(priv.id).toMatch(UUID);
    expect(priv).toMatchObject({
      scope: 'private',
      ownerId: ann.id,
      ownerName: 'Ann Ünï',
      revision: 1,
      schemaVersion: 1,
    });
    expect(priv.doc).toEqual(doc);
    expect(priv.createdAt).toBeInstanceOf(Date);
    const shared = await library.create({
      ...base,
      scope: 'shared',
      ownerId: bob.id,
      name: 'a shared',
      folder: 'Plant',
    });
    await library.create({ ...base, scope: 'private', ownerId: bob.id, name: 'bob private' });

    // Annie sees shared + her own private; bob's private stays hidden. No doc in lists.
    const seen = await library.list('dashboard', 's1', ann.id);
    expect(seen.map((r) => r.name)).toEqual(['b mine', 'a shared']); // folder '' sorts before 'Plant'
    expect(seen.every((r) => r.doc === undefined)).toBe(true);
    expect(await library.list('dashboard', 'nope', ann.id)).toEqual([]);
    expect(await library.list('trend', 's1', ann.id)).toEqual([]);
    expect((await library.get(shared.id))?.doc).toEqual(doc);
    expect(await library.get(NO_USER)).toBeNull();

    // updateDoc: compare-and-set on revision.
    const doc2 = { ...doc, name: 'Plant v2' };
    const up = await library.updateDoc(priv.id, 1, doc2, 1);
    expect(up.kind).toBe('ok');
    if (up.kind === 'ok') {
      expect(up.record.revision).toBe(2);
      expect(up.record.doc).toEqual(doc2);
      expect(up.record.updatedAt.getTime()).toBeGreaterThanOrEqual(priv.updatedAt.getTime());
    }
    expect(await library.updateDoc(priv.id, 1, doc, 1)).toEqual({
      kind: 'conflict',
      currentRevision: 2,
    });
    expect((await library.get(priv.id))?.doc).toEqual(doc2);
    expect(await library.updateDoc(NO_USER, 1, doc, 1)).toEqual({ kind: 'not_found' });

    // rename: name and/or folder, document untouched, revision bumped.
    const rn = await library.rename(priv.id, 2, { name: 'Renamed' });
    expect(rn.kind === 'ok' && rn.record).toMatchObject({
      name: 'Renamed',
      folder: '',
      revision: 3,
    });
    const mv = await library.rename(priv.id, 3, { folder: 'Reports' });
    expect(mv.kind === 'ok' && mv.record).toMatchObject({
      name: 'Renamed',
      folder: 'Reports',
      revision: 4,
    });
    expect((mv.kind === 'ok' && mv.record.doc) || null).toEqual(doc2);
    expect(await library.rename(priv.id, 2, { name: 'Stale' })).toEqual({
      kind: 'conflict',
      currentRevision: 4,
    });

    // soft delete: stale revision conflicts; success hides the item everywhere.
    expect(await library.softDelete(priv.id, 1)).toEqual({ kind: 'conflict', currentRevision: 4 });
    const del = await library.softDelete(priv.id, 4);
    expect(del.kind === 'ok' && del.record.id).toBe(priv.id);
    expect(await library.get(priv.id)).toBeNull();
    expect(await library.softDelete(priv.id, null)).toEqual({ kind: 'not_found' });
    expect(await library.updateDoc(priv.id, 4, doc, 1)).toEqual({ kind: 'not_found' });
    expect((await library.list('dashboard', 's1', ann.id)).map((r) => r.id)).toEqual([shared.id]);
    // unconditional delete
    expect((await library.softDelete(shared.id, null)).kind).toBe('ok');

    // concurrent writers: exactly one wins
    const item = await library.create({ ...base, scope: 'shared', ownerId: ann.id, name: 'race' });
    const results = await Promise.all(
      ['x', 'y'].map((c) => library.updateDoc(item.id, 1, { ...doc, name: c }, 1)),
    );
    expect(results.filter((r) => r.kind === 'ok')).toHaveLength(1);
    expect(results.filter((r) => r.kind === 'conflict')).toHaveLength(1);
  });
  it('alarms: rules (unique per site, kind, scope), open/touch/clear, one active per meter, ack once, paging', async () => {
    const rule = await alarms.createRule({
      siteId: 's1',
      kind: 'voltage_ln',
      scopeNodeId: null,
      enabled: true,
      priority: 'high',
      params: { nominalV: null, tolPct: 10 },
      raiseDelayS: 5,
      clearDelayS: 10,
    });
    expect(rule.id).toMatch(UUID);
    expect(rule).toMatchObject({
      scopeNodeId: null,
      enabled: true,
      params: { nominalV: null, tolPct: 10 },
    });
    const ruleBody = { ...rule, id: undefined, updatedAt: undefined };
    await expect(alarms.createRule({ ...ruleBody, priority: 'low' })).rejects.toBeInstanceOf(
      DuplicateError,
    );
    const scoped = await alarms.createRule({
      ...ruleBody,
      scopeNodeId: 'area-1',
      priority: 'medium',
    });
    expect(scoped.scopeNodeId).toBe('area-1');
    expect((await alarms.listRules('s1')).map((r) => r.scopeNodeId)).toEqual([null, 'area-1']);
    expect(await alarms.listRules('nope')).toEqual([]);
    const upd = await alarms.updateRule(rule.id, { enabled: false, params: { tolPct: 5.5 } });
    expect(upd).toMatchObject({ enabled: false, params: { tolPct: 5.5 }, priority: 'high' });
    expect((await alarms.updateRule(rule.id, { priority: 'low' }))?.params).toEqual({
      tolPct: 5.5,
    });
    expect(await alarms.updateRule(NO_USER, { enabled: true })).toBeNull();
    expect(await alarms.deleteRule(scoped.id)).toBe(true);
    expect(await alarms.deleteRule(scoped.id)).toBe(false);
    expect(await alarms.getRule(scoped.id)).toBeNull();

    const t0 = new Date('2026-12-03T10:00:00.000Z');
    const at = (ms: number) => new Date(t0.getTime() + ms);
    const base = {
      siteId: 's1',
      ruleId: rule.id,
      kind: 'voltage_ln' as const,
      priority: 'high' as const,
      peakValue: 205.5,
      lastValue: 205.5,
      threshold: 207,
      unit: 'V',
      tagKey: 'v_an',
      direction: 'low' as const,
      detail: { phase: 'L1', nominal: 230 },
    };
    const a1 = await alarms.open({ ...base, deviceId: 'mtr-10', startedAt: t0 });
    expect(a1.id).toMatch(UUID);
    expect(a1).toMatchObject({
      state: 'active',
      clearedAt: null,
      peakValue: 205.5,
      threshold: 207,
      detail: { phase: 'L1', nominal: 230 },
      acknowledgedAt: null,
    });
    expect(a1.startedAt.toISOString()).toBe(t0.toISOString());
    await expect(
      alarms.open({ ...base, deviceId: 'mtr-10', startedAt: t0 }),
    ).rejects.toBeInstanceOf(DuplicateError);
    // another meter, another kind, and a site-wide ('') alarm are separate keys
    const a2 = await alarms.open({ ...base, deviceId: 'empty-1', startedAt: at(1000) });
    const a3 = await alarms.open({
      ...base,
      kind: 'comm_loss',
      priority: 'medium',
      direction: 'lost',
      deviceId: '',
      peakValue: null,
      lastValue: null,
      threshold: null,
      tagKey: null,
      startedAt: at(2000),
    });
    expect((await alarms.listActive('s1')).map((a) => a.id)).toEqual([a3.id, a2.id, a1.id]);
    expect(await alarms.listActive('nope')).toEqual([]);

    await alarms.touch(a1.id, { lastValue: 203.25, peakValue: 203.25 });
    expect(await alarms.get(a1.id)).toMatchObject({
      lastValue: 203.25,
      peakValue: 203.25,
      priority: 'high',
    });
    await alarms.touch(a1.id, { lastValue: 210, peakValue: 203.25, priority: 'medium' });
    expect(await alarms.get(a1.id)).toMatchObject({ lastValue: 210, priority: 'medium' });

    // acknowledge: the first one wins, a second keeps the first
    const ack = await alarms.acknowledge(a1.id, 'Ålice', 'looking into it', at(5000));
    expect(ack.kind).toBe('ok');
    expect(ack.kind === 'ok' && ack.record).toMatchObject({
      acknowledgedBy: 'Ålice',
      ackNote: 'looking into it',
    });
    const again = await alarms.acknowledge(a1.id, 'Bob', null, at(6000));
    expect(again.kind).toBe('already');
    expect(again.kind === 'already' && again.record.acknowledgedBy).toBe('Ålice');
    expect(await alarms.acknowledge(NO_USER, 'x', null, t0)).toEqual({ kind: 'not_found' });

    // clear, after which the same key can be raised again
    expect(await alarms.clear(a1.id, at(60_000), 229.5)).toBe(true);
    expect(await alarms.clear(a1.id, at(61_000), 229.5)).toBe(false);
    const cleared = await alarms.get(a1.id);
    expect(cleared).toMatchObject({ state: 'cleared', lastValue: 229.5, peakValue: 203.25 });
    expect(cleared?.clearedAt?.toISOString()).toBe(at(60_000).toISOString());
    const a4 = await alarms.open({ ...base, deviceId: 'mtr-10', startedAt: at(120_000) });
    expect(a4.state).toBe('active');

    // history paging and filters (newest start first)
    const ids = async (f: Parameters<AlarmRepository['page']>[0]) =>
      (await alarms.page(f, 10)).map((a) => a.id);
    expect(await ids({ siteId: 's1' })).toEqual([a4.id, a3.id, a2.id, a1.id]);
    const p1 = await alarms.page({ siteId: 's1' }, 2);
    expect(p1.map((a) => a.id)).toEqual([a4.id, a3.id]);
    const last = p1[p1.length - 1];
    const p2 = await alarms.page({ siteId: 's1' }, 2, { startedAt: last.startedAt, id: last.id });
    expect(p2.map((a) => a.id)).toEqual([a2.id, a1.id]);
    expect(await ids({ siteId: 's1', state: 'cleared' })).toEqual([a1.id]);
    expect(await ids({ siteId: 's1', kind: 'comm_loss' })).toEqual([a3.id]);
    expect(await ids({ siteId: 's1', priority: 'medium' })).toEqual([a3.id, a1.id]);
    expect(await ids({ siteId: 's1', deviceId: 'empty-1' })).toEqual([a2.id]);
    expect(await ids({ siteId: 's1', deviceId: '' })).toEqual([a3.id]);
    expect(await ids({ siteId: 's1', acknowledged: true })).toEqual([a1.id]);
    expect(await ids({ siteId: 's1', acknowledged: false })).toEqual([a4.id, a3.id, a2.id]);
    expect(await ids({ siteId: 's1', from: at(1000), to: at(120_000) })).toEqual([a3.id, a2.id]);
    expect(await ids({ siteId: 'nope' })).toEqual([]);
  });
});
