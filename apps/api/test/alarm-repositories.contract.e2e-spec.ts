import { AppDbService } from '../src/app-db/app-db.service';
import {
  AlarmInstanceRecord,
  AlarmInstanceRepository,
  AlarmPickupInput,
  AlarmRuleRepository,
  IncidentRepository,
} from '../src/app-db/alarm.repositories';
import { AppRepositorySet, DuplicateError } from '../src/app-db/app.repositories';
import { MssqlAlarmRepositories } from '../src/app-db/mssql-alarm.repositories';
import { MssqlAppDb } from '../src/app-db/mssql-app-db';
import { MssqlAppRepositories } from '../src/app-db/mssql-app.repositories';
import { PgAlarmRepositories } from '../src/app-db/pg-alarm.repositories';
import { PgAppRepositories } from '../src/app-db/pg-app.repositories';
import { AppConfig } from '../src/config';
import { createFixture } from './db-fixture';
import { createMssqlFixture } from './mssql-fixture';
import { systemRuleUuid } from '../src/alarms/engine-map';

/**
 * Alarm repository contract (B1.6): the same assertions on every engine. PostgreSQL always runs
 * (DATABASE_URL); SQL Server runs when MSSQL_TEST_URL is set, and REQUIRE_MSSQL=1 (api-ci job app-mssql) turns a
 * missing URL into a failure instead of a skip.
 */
const pgAdminDsn = process.env.DATABASE_URL;
if (!pgAdminDsn) throw new Error('DATABASE_URL must be set for e2e tests');
const mssqlAdminDsn = process.env.MSSQL_TEST_URL;
if (!mssqlAdminDsn && process.env.REQUIRE_MSSQL === '1') {
  throw new Error('REQUIRE_MSSQL=1 but MSSQL_TEST_URL is not set');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NO_ID = '00000000-0000-4000-8000-000000000000';
const ACTOR_ID = '11111111-1111-4111-8111-111111111111';

interface Engine {
  name: string;
  setup: () => Promise<{
    app: AppRepositorySet;
    rules: AlarmRuleRepository;
    instances: AlarmInstanceRepository;
    incidents: IncidentRepository;
    teardown: () => Promise<void>;
  }>;
}

const engines: Engine[] = [
  {
    name: 'postgres',
    setup: async () => {
      const fx = await createFixture(pgAdminDsn);
      const db = new AppDbService({ databaseUrl: fx.dsn } as AppConfig);
      const a = new PgAlarmRepositories(db);
      return {
        app: new PgAppRepositories(db),
        ...a,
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
            const a = new MssqlAlarmRepositories(db);
            return {
              app: new MssqlAppRepositories(db),
              ...a,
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

const NOW = new Date('2026-12-03T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const H = 3600 * 1000;

let seq = 0;
const pick = (over: Partial<AlarmPickupInput> = {}): AlarmPickupInput => ({
  siteId: 's1',
  ruleId: NO_ID,
  ruleRevision: 1,
  kind: 'threshold',
  level: 'hi',
  category: 'power_quality',
  deviceId: `dev-${++seq}`,
  tagKey: 'v_an',
  priority: 'high',
  direction: 'high',
  unit: 'V',
  setpoint: 253,
  value: 260,
  at: ago(2 * H),
  ...over,
});

describe.each(engines)('alarm repositories contract: $name', ({ setup }) => {
  let teardown: () => Promise<void>;
  let app: AppRepositorySet;
  let rules: AlarmRuleRepository;
  let instances: AlarmInstanceRepository;
  let incidents: IncidentRepository;

  beforeAll(async () => {
    const s = await setup();
    teardown = s.teardown;
    ({ app, rules, instances, incidents } = s);
  });

  afterAll(async () => {
    await teardown?.();
  });

  // ------------------------------------------------------------------------------------------- rules

  it('rules: create, revision check, soft delete, several rules of one kind, system overrides', async () => {
    const t0 = ago(10 * H);
    const doc = {
      schemaVersion: 1,
      type: 'threshold',
      tagKey: 'v_an',
      levels: { hi: { setpoint: 253 } },
    };
    const r1 = await rules.create({
      siteId: 's1',
      name: 'High voltage',
      kind: 'threshold',
      category: 'power_quality',
      priority: 'high',
      doc,
      createdBy: 'Ålice Ünï',
      raiseDelayS: 5,
      clearDelayS: 10,
      at: t0,
    });
    expect(r1.id).toMatch(UUID);
    expect(r1).toMatchObject({
      name: 'High voltage',
      revision: 1,
      legacy: false,
      enabled: true,
      scopeNodeId: null,
      doc,
      createdBy: 'Ålice Ünï',
      deletedAt: null,
      isSystemOverride: false,
      raiseDelayS: 5,
      clearDelayS: 10,
    });
    expect(r1.createdAt.getTime()).toBe(t0.getTime());

    // a second rule of the same kind and scope is allowed (the legacy unique index only covers doc-less rows)
    const r2 = await rules.create({
      siteId: 's1',
      name: 'High voltage 2',
      kind: 'threshold',
      category: 'power_quality',
      priority: 'low',
      scopeNodeId: 'area-1',
      doc: { ...doc, tagKey: 'v_bn' },
      at: t0,
    });
    expect(r2.scopeNodeId).toBe('area-1');

    // optimistic locking
    const u1 = await rules.update(r1.id, { enabled: false, priority: 'medium' }, 1, ago(9 * H));
    expect(u1).toMatchObject({
      kind: 'ok',
      record: { revision: 2, enabled: false, priority: 'medium' },
    });
    expect(await rules.update(r1.id, { name: 'x' }, 1, ago(9 * H))).toEqual({
      kind: 'conflict',
      currentRevision: 2,
    });
    const u2 = await rules.update(
      r1.id,
      { name: 'Renamed', doc: { ...doc, delayOnS: 3 }, params: { a: 1.5 } },
      null,
      ago(8 * H),
    );
    expect(u2).toMatchObject({
      kind: 'ok',
      record: { revision: 3, name: 'Renamed', params: { a: 1.5 }, doc: { delayOnS: 3 } },
    });
    expect(await rules.update(NO_ID, { name: 'x' }, null, NOW)).toEqual({ kind: 'not_found' });

    expect((await rules.list('s1')).map((r) => r.id)).toEqual(
      expect.arrayContaining([r1.id, r2.id]),
    );
    expect((await rules.list('s1', { enabledOnly: true })).map((r) => r.id)).not.toContain(r1.id);
    expect(await rules.list('nope')).toEqual([]);

    // soft delete
    expect(await rules.softDelete(r2.id, 9, NOW)).toEqual({ kind: 'conflict', currentRevision: 1 });
    const del = await rules.softDelete(r2.id, 1, NOW);
    expect(del).toMatchObject({ kind: 'ok', record: { revision: 2 } });
    expect(del.kind === 'ok' && del.record.deletedAt?.getTime()).toBe(NOW.getTime());
    expect(await rules.get(r2.id)).toBeNull();
    expect((await rules.list('s1')).map((r) => r.id)).not.toContain(r2.id);
    expect(await rules.softDelete(r2.id, null, NOW)).toEqual({ kind: 'not_found' });
    expect(await rules.update(r2.id, { name: 'y' }, null, NOW)).toEqual({ kind: 'not_found' });

    // legacy (doc-less) rules keep the W5 uniqueness among themselves
    const legacy = {
      siteId: 's1',
      name: '',
      kind: 'frequency' as const,
      category: 'power_quality' as const,
      priority: 'medium' as const,
      params: { nominalHz: 50, tolHz: 0.5 },
      doc: null,
      at: t0,
    };
    await rules.create(legacy);
    await expect(rules.create(legacy)).rejects.toBeInstanceOf(DuplicateError);
    await expect(rules.create({ ...legacy, scopeNodeId: 'area-9' })).resolves.toBeDefined();

    // system overrides: one row per built-in rule key, idempotent
    const o1 = await rules.setSystemOverride('s1', 'comm_loss', {
      enabled: false,
      by: 'Bob',
      at: t0,
    });
    expect(o1).toMatchObject({
      isSystemOverride: true,
      kind: 'system',
      name: 'comm_loss',
      enabled: false,
      revision: 1,
    });
    const o2 = await rules.setSystemOverride('s1', 'comm_loss', {
      priority: 'info',
      by: 'Bob',
      at: NOW,
    });
    expect(o2).toMatchObject({ id: o1.id, enabled: false, priority: 'info', revision: 2 });
    await rules.setSystemOverride('s1', 'stale', { enabled: true, by: null, at: NOW });
    expect((await rules.listSystemOverrides('s1')).map((r) => r.name)).toEqual([
      'comm_loss',
      'stale',
    ]);
  });

  it('rules: a W5 row without doc is read back with a synthesised doc (no data migration)', async () => {
    const w5 = await app.alarms.createRule({
      siteId: 's1',
      kind: 'power_factor',
      scopeNodeId: 'area-2',
      enabled: true,
      priority: 'medium',
      params: { min: 0.9 },
      raiseDelayS: 5,
      clearDelayS: 10,
    });
    const r = await rules.get(w5.id);
    expect(r).toMatchObject({
      id: w5.id,
      legacy: true,
      kind: 'power_factor',
      category: 'general', // W5 code inserts rows after the migration: the column default applies
      name: '',
      revision: 1,
      scopeNodeId: 'area-2',
      params: { min: 0.9 },
      raiseDelayS: 5,
      clearDelayS: 10,
      doc: {
        legacy: true,
        type: 'power_factor',
        category: 'general',
        name: 'Power factor',
        priority: 'medium',
        scope: { kind: 'node', id: 'area-2', includeDescendants: true },
        delayOnS: 5,
        delayOffS: 10,
        params: { min: 0.9 },
      },
    });
    // an update through the new repository stores the doc and bumps the revision
    const u = await rules.update(w5.id, { doc: { type: 'pf_min', min: 0.85 } }, 1, NOW);
    expect(u).toMatchObject({
      kind: 'ok',
      record: { legacy: false, revision: 2, doc: { type: 'pf_min' } },
    });
    // the W5 repository still reads the row
    expect(await app.alarms.getRule(w5.id)).toMatchObject({ id: w5.id, kind: 'power_factor' });
  });

  // ------------------------------------------------------------------------------------------ instances

  it('instances: pick-up, repeat, levels, drop-out, occurrences, extremes, re-arm', async () => {
    const p = pick({ deviceId: 'life-1', value: 260, extremePhase: 'L2' });
    const opened = await instances.pickup(p);
    expect(opened.kind).toBe('opened');
    const a = opened.alarm;
    expect(a.id).toMatch(UUID);
    expect(a).toMatchObject({
      state: 'active',
      ackState: 'active_unacked',
      level: 'hi',
      category: 'power_quality',
      deviceId: 'life-1',
      tagKey: 'v_an',
      priority: 'high',
      setpoint: 253,
      lastValue: 260,
      extremeValue: 260,
      extremePhase: 'L2',
      revision: 1,
      suppressed: false,
      chattering: false,
      shelvedUntil: null,
      incidentId: null,
      ruleId: NO_ID,
      ruleRevision: 1,
      unit: 'V',
      detail: {},
    });
    expect(a.startedAt.getTime()).toBe(p.at.getTime());
    expect(a.lastPickupAt.getTime()).toBe(p.at.getTime());
    expect(a.extremeAt?.getTime()).toBe(p.at.getTime());

    // a pick-up transition was appended
    const h1 = await instances.history({ siteId: 's1', alarmId: a.id });
    expect(h1.items.map((t) => t.kind)).toEqual(['pickup']);
    expect(h1.items[0]).toMatchObject({ alarmId: a.id, value: 260, siteId: 's1' });

    // same key again: refreshed, not duplicated; a priority change bumps the revision
    const again = await instances.pickup({ ...p, value: 262, at: ago(H), priority: 'medium' });
    expect(again.kind).toBe('existing');
    expect(again.alarm).toMatchObject({
      id: a.id,
      lastValue: 262,
      priority: 'medium',
      revision: 2,
    });
    expect(again.alarm.startedAt.getTime()).toBe(p.at.getTime());
    expect(again.alarm.lastPickupAt.getTime()).toBe(ago(H).getTime());
    expect((await instances.history({ siteId: 's1', alarmId: a.id })).items).toHaveLength(1);

    // another level of the same rule and device is a separate instance
    const lo = await instances.pickup({ ...p, level: 'hihi', value: 270 });
    expect(lo.kind).toBe('opened');
    expect(lo.alarm.id).not.toBe(a.id);

    // extremes
    const ex = await instances.recordExtreme(a.id, { value: 275, phase: 'L3', at: ago(H / 2) });
    expect(ex).toMatchObject({ extremeValue: 275, extremePhase: 'L3', revision: 2 });
    expect(ex?.extremeAt?.getTime()).toBe(ago(H / 2).getTime());
    expect(await instances.recordExtreme(NO_ID, { value: 1, phase: null, at: NOW })).toBeNull();

    // drop-out
    const drop = await instances.dropout(a.id, ago(H / 4), 240);
    expect(drop).toMatchObject({
      state: 'cleared',
      ackState: 'rtn_unacked',
      lastValue: 240,
      revision: 3,
    });
    expect(drop?.clearedAt?.getTime()).toBe(ago(H / 4).getTime());
    expect(await instances.dropout(a.id, NOW, null)).toBeNull();
    expect(await instances.recordExtreme(a.id, { value: 300, phase: null, at: NOW })).toBeNull();

    // a new pick-up after the drop-out is a new occurrence
    const second = await instances.pickup({ ...p, value: 261, at: ago(H / 8) });
    expect(second.kind).toBe('opened');
    expect(second.alarm.id).not.toBe(a.id);
    expect(await instances.occurrences(second.alarm.id)).toBe(2);
    expect(await instances.occurrences(a.id)).toBe(2);
    expect(await instances.occurrences(lo.alarm.id)).toBe(1);

    // transitions of the first occurrence, oldest last
    const kinds = (await instances.history({ siteId: 's1', alarmId: a.id })).items.map(
      (t) => t.kind,
    );
    expect(kinds).toEqual(['dropout', 'extreme', 'pickup']);

    // re-arm: a pick-up on an acknowledged active alarm clears the ack
    const ack = await instances.ack(
      second.alarm.id,
      { by: 'Bob', actorId: ACTOR_ID, note: 'seen', at: ago(H / 16) },
      null,
    );
    expect(ack.kind).toBe('ok');
    const rearmed = await instances.pickup({ ...p, value: 263, at: NOW, rearm: true });
    expect(rearmed.kind).toBe('existing');
    expect(rearmed.alarm).toMatchObject({
      id: second.alarm.id,
      ackState: 'active_unacked',
      acknowledgedAt: null,
      acknowledgedBy: null,
      ackNote: null,
    });
    expect(
      (await instances.history({ siteId: 's1', alarmId: second.alarm.id })).items.map(
        (t) => t.kind,
      ),
    ).toEqual(['pickup', 'ack', 'pickup']);

    // extreme_value is the only source: touch never writes it
    await instances.touch(second.alarm.id, 999);
    expect(await instances.get(second.alarm.id)).toMatchObject({
      lastValue: 999,
      extremeValue: 261,
    });
    expect(await instances.get(NO_ID)).toBeNull();
  });

  it('instances: ack with revision check, already, rtn_unacked to normal, bulk ack', async () => {
    const a = (await instances.pickup(pick({ deviceId: 'ack-1' }))).alarm;
    const actor = { by: 'Ålice Ünï', actorId: ACTOR_ID, note: 'looking – ok', at: ago(H) };

    expect(await instances.ack(a.id, actor, a.revision + 5)).toEqual({
      kind: 'conflict',
      currentRevision: a.revision,
    });
    expect((await instances.get(a.id))?.acknowledgedAt).toBeNull();

    const ok = await instances.ack(a.id, actor, a.revision);
    expect(ok.kind).toBe('ok');
    expect(ok.kind === 'ok' && ok.alarm).toMatchObject({
      ackState: 'active_acked',
      acknowledgedBy: 'Ålice Ünï',
      ackNote: 'looking – ok',
      revision: a.revision + 1,
    });
    expect(ok.kind === 'ok' && ok.alarm.acknowledgedAt?.getTime()).toBe(actor.at.getTime());
    // acking twice is always `already`, even with a stale pre-ack revision
    expect((await instances.ack(a.id, actor, null)).kind).toBe('already');
    expect((await instances.ack(a.id, actor, a.revision + 1)).kind).toBe('already');
    expect(await instances.ack(a.id, actor, a.revision)).toMatchObject({ kind: 'already' });
    expect(await instances.ack(NO_ID, actor, null)).toEqual({ kind: 'not_found' });

    const tr = (await instances.history({ siteId: 's1', alarmId: a.id, kinds: ['ack'] })).items;
    expect(tr).toHaveLength(1);
    expect(tr[0]).toMatchObject({
      actorId: ACTOR_ID,
      actorName: 'Ålice Ünï',
      note: 'looking – ok',
    });

    // return to normal: drop-out, then ack moves rtn_unacked to normal
    const b = (await instances.pickup(pick({ deviceId: 'ack-2' }))).alarm;
    const cleared = await instances.dropout(b.id, ago(H / 2), null);
    expect(cleared?.ackState).toBe('rtn_unacked');
    expect(cleared?.detail).not.toHaveProperty('clearReason');

    // a clear caused by the rule going away says so in `detail` (X3Q-P2R-06)
    const gone = (await instances.pickup(pick({ deviceId: 'ack-gone' }))).alarm;
    const goneDrop = await instances.dropout(gone.id, ago(H / 2), null, 'rule_removed');
    expect(goneDrop?.detail).toMatchObject({ clearReason: 'rule_removed' });
    expect((await instances.get(gone.id))?.detail).toMatchObject({ clearReason: 'rule_removed' });
    const n = await instances.ack(b.id, actor, null);
    expect(n.kind === 'ok' && n.alarm.ackState).toBe('normal');

    // bulk: independent outcomes in input order
    const c = (await instances.pickup(pick({ deviceId: 'ack-3' }))).alarm;
    const d = (await instances.pickup(pick({ deviceId: 'ack-4' }))).alarm;
    const res = await instances.ackMany(
      [{ id: c.id }, { id: d.id, expectedRevision: 99 }, { id: NO_ID }, { id: a.id }],
      { ...actor, note: null },
    );
    expect(res.map((r) => r.kind)).toEqual(['ok', 'conflict', 'not_found', 'already']);
    expect((await instances.get(d.id))?.acknowledgedAt).toBeNull();
    expect((await instances.get(c.id))?.ackNote).toBeNull();
  });

  // ----------------------------------------------------------------- views, counts, keyset (AD-B3)

  it('views and counts follow the AD-B3 table (shelved and suppressed excluded), keyset paging is stable', async () => {
    const before = await instances.counts('s1', NOW);
    const rule = await rules.create({
      siteId: 's1',
      name: 'Voltage Sag Q-test',
      kind: 'threshold',
      category: 'power_quality',
      priority: 'high',
      doc: { type: 'threshold' },
      at: ago(30 * H),
    });
    const t0 = ago(2 * H); // three alarms share this exact pick-up time (tie-break by id)
    const A = (
      await instances.pickup(pick({ deviceId: 'c-a', ruleId: rule.id, priority: 'high', at: t0 }))
    ).alarm;
    const B = (await instances.pickup(pick({ deviceId: 'c-b', priority: 'medium', at: t0 }))).alarm;
    const C = (
      await instances.pickup(pick({ deviceId: 'c-c', priority: 'low', kind: 'frequency', at: t0 }))
    ).alarm;
    const D = (await instances.pickup(pick({ deviceId: 'c-d', priority: 'low', at: ago(48 * H) })))
      .alarm;
    const E = (await instances.pickup(pick({ deviceId: 'c-e', priority: 'high', at: ago(3 * H) })))
      .alarm;
    const F = (await instances.pickup(pick({ deviceId: 'c-f', priority: 'info', at: ago(4 * H) })))
      .alarm;
    await instances.pickup(pick({ deviceId: 'c-g', priority: 'info', at: ago(5 * H) }));
    const Hh = (await instances.pickup(pick({ deviceId: 'c-h', priority: 'high', at: ago(6 * H) })))
      .alarm;
    await instances.pickup(
      pick({
        deviceId: 'c-s',
        priority: 'medium',
        kind: 'comm_loss',
        level: '',
        category: 'system_health',
        direction: 'lost',
        tagKey: null,
        setpoint: null,
        value: null,
        at: ago(7 * H),
      }),
    );
    const actor = { by: 'Bob', actorId: ACTOR_ID, note: null, at: ago(H) };
    await instances.ack(B.id, actor, null); // active_acked
    await instances.dropout(C.id, ago(H), null); // rtn_unacked
    await instances.dropout(D.id, ago(47 * H), null);
    await instances.ack(D.id, { ...actor, at: ago(46 * H) }, null); // normal
    const shelved = await instances.shelve(E.id, {
      until: new Date(NOW.getTime() + H),
      by: 'Bob',
      note: 'testing',
      actorId: ACTOR_ID,
      at: ago(H),
    });
    expect(shelved).toMatchObject({ shelvedBy: 'Bob', shelveNote: 'testing' });
    expect(shelved?.shelvedUntil?.getTime()).toBe(NOW.getTime() + H);
    await instances.setSuppressed(F.id, true, ago(H));
    await instances.shelve(Hh.id, {
      until: ago(H),
      by: 'Bob',
      note: 'expired',
      actorId: null,
      at: ago(2 * H),
    }); // expired shelf
    expect(await instances.get(Hh.id)).toMatchObject({ ackState: 'active_unacked' });

    // counters (deltas, other tests share the site): A,H high; B,S medium; C low; G info; unacked A,C,G,H,S; shelved E
    const after = await instances.counts('s1', NOW);
    expect({
      high: after.high - before.high,
      medium: after.medium - before.medium,
      low: after.low - before.low,
      info: after.info - before.info,
      unacked: after.unacked - before.unacked,
      shelved: after.shelved - before.shelved,
    }).toEqual({ high: 2, medium: 2, low: 1, info: 1, unacked: 5, shelved: 1 });
    // the shelf expires: E re-enters the counts with its previous ack state, no new occurrence
    const later = await instances.counts('s1', new Date(NOW.getTime() + 2 * H));
    expect(later.high - after.high).toBeGreaterThanOrEqual(1);
    expect(await instances.occurrences(E.id)).toBe(1);

    const devs = ['c-a', 'c-b', 'c-c', 'c-d', 'c-e', 'c-f', 'c-g', 'c-h', 'c-s'];
    const ids = async (f: Parameters<AlarmInstanceRepository['list']>[1]) =>
      (await instances.list('s1', { deviceIds: devs, now: NOW, limit: 100, ...f })).items
        .map((i) => i.deviceId)
        .sort();

    expect(await ids({ view: 'active' })).toEqual(['c-a', 'c-b', 'c-g', 'c-h', 'c-s']);
    expect(await ids({ view: 'active', shelved: 'include' })).toEqual([
      'c-a',
      'c-b',
      'c-e',
      'c-g',
      'c-h',
      'c-s',
    ]);
    expect(await ids({ view: 'active', shelved: 'only' })).toEqual(['c-e']);
    expect(await ids({ view: 'unacked' })).toEqual(['c-a', 'c-c', 'c-g', 'c-h', 'c-s']);
    expect(await ids({ view: 'recent' })).toEqual(['c-a', 'c-b', 'c-c', 'c-g', 'c-h', 'c-s']);
    expect(await ids({ view: 'system_health' })).toEqual(['c-s']);
    expect(await ids({ view: 'all', shelved: 'include' })).toEqual(devs);
    expect(await ids({ view: 'all' })).toEqual(devs.filter((d) => d !== 'c-e'));

    // filters
    expect(await ids({ view: 'active', priority: ['high'] })).toEqual(['c-a', 'c-h']);
    expect(await ids({ view: 'all', shelved: 'include', kind: ['frequency'] })).toEqual(['c-c']);
    expect(await ids({ view: 'all', shelved: 'include', category: ['system_health'] })).toEqual([
      'c-s',
    ]);
    expect(
      await ids({ view: 'all', shelved: 'include', deviceIds: ['c-b', 'c-d', 'zzz'] }),
    ).toEqual(['c-b', 'c-d']);
    expect(await ids({ view: 'all', deviceIds: [] })).toEqual([]);
    expect(await ids({ view: 'all', shelved: 'include', q: 'C-A' })).toEqual(['c-a']);
    expect(await ids({ view: 'all', shelved: 'include', q: 'sag q-test' })).toEqual(['c-a']); // rule name
    expect(await ids({ view: 'all', shelved: 'include', q: 'v_an' })).toHaveLength(8); // tag key; c-s has none
    expect(await ids({ view: 'all', shelved: 'include', q: '%' })).toEqual([]);
    expect(await ids({ view: 'all', shelved: 'include', q: "c-a'; --" })).toEqual([]);
    expect(
      await ids({ view: 'all', shelved: 'include', from: ago(3 * H + 1), to: ago(H) }),
    ).toEqual(['c-a', 'c-b', 'c-c', 'c-e']);

    // keyset paging: ties on last_pickup_at (A, B, C) are ordered by id, no row repeated or skipped
    const seen: AlarmInstanceRecord[] = [];
    let cursor: { lastPickupAt: Date; id: string } | undefined;
    let pages = 0;
    do {
      const page = await instances.list('s1', {
        view: 'all',
        shelved: 'include',
        deviceIds: devs,
        now: NOW,
        limit: 2,
        ...(cursor ? { after: cursor } : {}),
      });
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...page.items);
      cursor = page.next ?? undefined;
      pages++;
    } while (cursor && pages < 20);
    expect(pages).toBe(5);
    expect(seen.map((i) => i.deviceId).sort()).toEqual(devs);
    for (let i = 1; i < seen.length; i++) {
      const p = seen[i - 1] as AlarmInstanceRecord;
      const c = seen[i] as AlarmInstanceRecord;
      const dt = p.lastPickupAt.getTime() - c.lastPickupAt.getTime();
      expect(dt > 0 || (dt === 0 && p.id > c.id)).toBe(true);
    }
    expect(
      (await instances.list('s1', { view: 'all', deviceIds: devs, limit: 100000, now: NOW })).items
        .length,
    ).toBe(8);
    expect((await instances.listActive('s1')).every((i) => i.state === 'active')).toBe(true);

    // unshelve / unsuppress write their transitions and restore the counts
    expect(
      (await instances.unshelve(E.id, ago(H / 4), { by: 'Bob', actorId: ACTOR_ID }))?.shelvedUntil,
    ).toBeNull();
    const revE = (await instances.get(E.id))?.revision;
    expect((await instances.unshelve(E.id, NOW))?.revision).toBe(revE); // not shelved: no change, no transition
    expect((await instances.setSuppressed(F.id, false, ago(H / 4)))?.suppressed).toBe(false);
    const revF = (await instances.get(F.id))?.revision;
    expect((await instances.setSuppressed(F.id, false, NOW))?.revision).toBe(revF);
    expect(
      (await instances.history({ siteId: 's1', alarmId: E.id })).items.map((t) => t.kind),
    ).toEqual(['unshelve', 'shelve', 'pickup']);
    expect(
      (await instances.history({ siteId: 's1', alarmId: F.id })).items.map((t) => t.kind),
    ).toEqual(['unsuppress', 'suppress', 'pickup']);
    const final = await instances.counts('s1', NOW);
    expect({
      high: final.high - before.high,
      info: final.info - before.info,
      shelved: final.shelved - before.shelved,
    }).toEqual({
      high: 3,
      info: 2,
      shelved: 0,
    });
    await instances.setChattering(A.id, true);
    expect((await instances.get(A.id))?.chattering).toBe(true);
  });

  it('F-12b: the data-gap record is in no count, and its detail can be merged', async () => {
    const before = await instances.counts('s1', NOW);
    const gap = (
      await instances.pickup(
        pick({
          deviceId: 'gw-gap',
          ruleId: systemRuleUuid('sys.line_gap'),
          kind: 'system',
          level: '',
          priority: 'low',
          detail: { ruleName: 'Data gap', notCounted: true },
        }),
      )
    ).alarm;
    expect(await instances.counts('s1', NOW)).toEqual(before);

    await instances.setDetail(gap.id, { ruleName: 'Data gap 2', linkedAlarmId: 'x' });
    expect((await instances.get(gap.id))?.detail).toEqual({
      ruleName: 'Data gap 2',
      notCounted: true,
      linkedAlarmId: 'x',
    });
  });

  it('a pick-up of an open row stores the alarm text it carries and keeps the rest of the detail', async () => {
    const first = pick({
      deviceId: 'renamed-1',
      detail: { ruleName: 'Partial read (a)', phase: 'x' },
    });
    const row = (await instances.pickup(first)).alarm;
    const again = await instances.pickup({ ...first, detail: { ruleName: 'Partial read (a, b)' } });
    expect(again.kind).toBe('existing');
    expect((await instances.get(row.id))?.detail).toEqual({
      ruleName: 'Partial read (a, b)',
      phase: 'x',
    });
  });

  it('transitions: append and keyset history (time desc, id desc) with filters', async () => {
    const a = (await instances.pickup(pick({ deviceId: 'tr-1' }))).alarm;
    const t0 = ago(H);
    for (let i = 0; i < 5; i++) {
      await instances.appendTransition({
        alarmId: a.id,
        siteId: 's1',
        kind: 'extreme',
        value: 100 + i,
        at: t0,
      });
    }
    const last = await instances.appendTransition({
      alarmId: a.id,
      siteId: 's1',
      kind: 'suppress',
      value: null,
      actorName: 'Ålice',
      note: 'ünï',
      at: ago(H / 2),
    });
    expect(last).toMatchObject({
      alarmId: a.id,
      kind: 'suppress',
      value: null,
      actorName: 'Ålice',
      note: 'ünï',
    });
    expect(last.id).toMatch(/^\d+$/);
    expect(last.time.getTime()).toBe(ago(H / 2).getTime());

    const all = (await instances.history({ siteId: 's1', alarmId: a.id, limit: 100 })).items;
    expect(all).toHaveLength(7); // pickup + 5 extremes + suppress
    const seen: string[] = [];
    let after: { time: Date; id: string } | undefined;
    let pages = 0;
    do {
      const p = await instances.history({
        siteId: 's1',
        alarmId: a.id,
        limit: 2,
        ...(after ? { after } : {}),
      });
      seen.push(...p.items.map((t) => t.id));
      after = p.next ?? undefined;
      pages++;
    } while (after && pages < 20);
    expect(pages).toBe(4);
    expect(seen).toEqual(all.map((t) => t.id));
    expect(new Set(seen).size).toBe(7);

    expect(
      (await instances.history({ siteId: 's1', alarmId: a.id, kinds: ['extreme'], limit: 100 }))
        .items,
    ).toHaveLength(5);
    expect(
      (
        await instances.history({ siteId: 's1', alarmId: a.id, from: ago(H / 2), limit: 100 })
      ).items.map((t) => t.kind),
    ).toEqual(['suppress']);
    expect(
      (await instances.history({ siteId: 's1', alarmId: a.id, to: t0, limit: 100 })).items.map(
        (t) => t.kind,
      ),
    ).toEqual(['pickup']);
    expect((await instances.history({ siteId: 'nope', limit: 10 })).items).toEqual([]);
    // site history sees transitions of every alarm of the site
    expect((await instances.history({ siteId: 's1', limit: 1000 })).items.length).toBeGreaterThan(
      7,
    );
    // cascade: no orphan transitions are possible (FK), a transition for a missing alarm is rejected
    await expect(
      instances.appendTransition({ alarmId: NO_ID, siteId: 's1', kind: 'ack', at: NOW }),
    ).rejects.toBeDefined();
  });

  // ---------------------------------------------------------------------------------------------- incidents

  it('incidents: create, attach (counts stay exact), title, close, open list, keyset paging', async () => {
    const a1 = (await instances.pickup(pick({ deviceId: 'inc-1', priority: 'low' }))).alarm;
    const a2 = (await instances.pickup(pick({ deviceId: 'inc-2', priority: 'high' }))).alarm;
    const a3 = (
      await instances.pickup(pick({ deviceId: 'inc-2', level: 'hihi', priority: 'medium' }))
    ).alarm;
    const t0 = ago(H);
    const inc = await incidents.create({
      siteId: 's1',
      signature: 'power_quality:threshold:v_an:hi',
      category: 'power_quality',
      title: 'High voltage on 1 meter',
      startedAt: t0,
      maxPriority: 'low',
    });
    expect(inc.id).toMatch(UUID);
    expect(inc).toMatchObject({
      alarmCount: 0,
      deviceCount: 0,
      endedAt: null,
      maxPriority: 'low',
      category: 'power_quality',
    });
    expect(inc.startedAt.getTime()).toBe(t0.getTime());

    expect(await incidents.attach(inc.id, a1.id)).toMatchObject({
      alarmCount: 1,
      deviceCount: 1,
      maxPriority: 'low',
    });
    expect(await incidents.attach(inc.id, a2.id, 'High voltage on 2 meters (Ünï)')).toMatchObject({
      alarmCount: 2,
      deviceCount: 2,
      maxPriority: 'high',
      title: 'High voltage on 2 meters (Ünï)',
    });
    expect(await incidents.attach(inc.id, a3.id)).toMatchObject({
      alarmCount: 3,
      deviceCount: 2,
      maxPriority: 'high',
    });
    expect(await incidents.attach(inc.id, a3.id)).toMatchObject({ alarmCount: 3, deviceCount: 2 }); // idempotent
    expect(await incidents.attach(inc.id, NO_ID)).toBeNull();
    expect(await incidents.attach(NO_ID, a1.id)).toBeNull();
    expect((await instances.get(a1.id))?.incidentId).toBe(inc.id);

    // moving an alarm to another incident fixes both counts
    const other = await incidents.create({
      siteId: 's1',
      signature: 'x',
      category: 'general',
      title: 'Other',
      startedAt: ago(H / 2),
      maxPriority: 'low',
    });
    expect(await incidents.attach(other.id, a2.id)).toMatchObject({
      alarmCount: 1,
      deviceCount: 1,
      maxPriority: 'high',
    });
    expect(await incidents.get(inc.id)).toMatchObject({
      alarmCount: 2,
      deviceCount: 2,
      maxPriority: 'medium',
    });

    const detail = await incidents.get(inc.id);
    expect(detail?.alarmIds.sort()).toEqual([a1.id, a3.id].sort());
    expect(await incidents.get(NO_ID)).toBeNull();

    expect((await incidents.listOpen('s1')).map((i) => i.id)).toEqual([other.id, inc.id]);
    const closed = await incidents.close(inc.id, ago(H / 4));
    expect(closed?.endedAt?.getTime()).toBe(ago(H / 4).getTime());
    expect((await incidents.close(inc.id, NOW))?.endedAt?.getTime()).toBe(ago(H / 4).getTime()); // idempotent
    expect(await incidents.close(NO_ID, NOW)).toBeNull();
    expect((await incidents.listOpen('s1')).map((i) => i.id)).toEqual([other.id]);
    expect((await incidents.list('s1', { open: false })).items.map((i) => i.id)).toEqual([inc.id]);
    expect((await incidents.list('s1', { open: true })).items.map((i) => i.id)).toEqual([other.id]);
    expect((await incidents.list('s1', { from: ago(H / 2) })).items.map((i) => i.id)).toEqual([
      other.id,
    ]);

    // keyset paging over incidents sharing a start time
    const same = ago(10 * H);
    for (let i = 0; i < 3; i++) {
      await incidents.create({
        siteId: 's1',
        signature: `s${i}`,
        category: 'general',
        title: `t${i}`,
        startedAt: same,
        maxPriority: 'info',
      });
    }
    const seen: string[] = [];
    let after: { startedAt: Date; id: string } | undefined;
    let pages = 0;
    do {
      const p = await incidents.list('s1', { limit: 2, ...(after ? { after } : {}) });
      seen.push(...p.items.map((i) => i.id));
      after = p.next ?? undefined;
      pages++;
    } while (after && pages < 20);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(pages).toBe(3);
  });

  // ---------------------------------------------------------------------------------- W5 row read-back

  it('W5 rows (no last_pickup_at, level, extreme) read back and take part in the new views', async () => {
    const t0 = new Date('2026-12-03T09:00:00.000Z');
    const w5 = await app.alarms.open({
      siteId: 's1',
      ruleId: null,
      kind: 'voltage_ln',
      deviceId: 'w5-dev',
      priority: 'high',
      startedAt: t0,
      peakValue: 205.5,
      lastValue: 205.5,
      threshold: 207,
      unit: 'V',
      tagKey: 'v_an',
      direction: 'low',
      detail: { phase: 'L1' },
    });
    const a = await instances.get(w5.id);
    expect(a).toMatchObject({
      id: w5.id,
      ruleId: null,
      kind: 'voltage_ln',
      level: '',
      category: 'general',
      state: 'active',
      ackState: 'active_unacked',
      setpoint: 207,
      lastValue: 205.5,
      revision: 1,
      suppressed: false,
      ruleRevision: 0,
      detail: { phase: 'L1' },
    });
    expect(a?.lastPickupAt.getTime()).toBe(t0.getTime()); // falls back to started_at
    expect(a?.extremeValue).toBeNull(); // extreme_value is the only source (peak_value is not read)

    const list = await instances.list('s1', { view: 'active', deviceIds: ['w5-dev'], now: NOW });
    expect(list.items.map((i) => i.id)).toEqual([w5.id]);
    // pick-up on the same (null rule, device, level) key finds the W5 row
    const again = await instances.pickup(
      pick({
        ruleId: null,
        deviceId: 'w5-dev',
        level: '',
        kind: 'voltage_ln',
        value: 200,
        at: NOW,
      }),
    );
    expect(again.kind).toBe('existing');
    expect(again.alarm.id).toBe(w5.id);
    // ack and drop-out work on it
    expect(
      (await instances.ack(w5.id, { by: 'Bob', actorId: null, note: null, at: NOW }, 1)).kind,
    ).toBe('ok');
    expect((await instances.dropout(w5.id, NOW, 210))?.ackState).toBe('normal');
    // the W5 repository still reads what the new one wrote
    expect(await app.alarms.get(w5.id)).toMatchObject({ state: 'cleared', acknowledgedBy: 'Bob' });
  });

  it('B1.10: pickup counts, stored occurrence counts, silent extremes and the W5 history filters', async () => {
    const a = await instances.pickup(pick({ ruleId: NO_ID, deviceId: 'cnt-dev', level: 'hi' }));
    expect(a.kind).toBe('opened');
    const id = a.alarm.id;
    // a re-arm pick-up counts only when it clears an acknowledgement (an unacknowledged row just stays active), so
    // acknowledge, then re-arm, twice: three pick-ups in all, still one row
    for (let i = 0; i < 2; i++) {
      expect(
        (
          await instances.ack(
            id,
            { by: 'Bob', actorId: null, note: null, at: ago(H - 500 - i * 1000) },
            null,
          )
        ).kind,
      ).toBe('ok');
      await instances.pickup(
        pick({
          ruleId: NO_ID,
          deviceId: 'cnt-dev',
          level: 'hi',
          rearm: true,
          at: ago(H - i * 1000),
        }),
      );
    }
    const counts = await instances.pickupCounts([id, NO_ID]);
    expect(counts.get(id)).toBe(3);
    expect(counts.has(NO_ID)).toBe(false);
    await instances.dropout(id, ago(30 * 60 * 1000), 250);
    const second = await instances.pickup(
      pick({ ruleId: NO_ID, deviceId: 'cnt-dev', level: 'hi', at: ago(10 * 60 * 1000) }),
    );
    expect(second.kind).toBe('opened');
    const stored = await instances.occurrenceCounts('s1');
    expect(stored.get(`${NO_ID}|cnt-dev|hi`)).toBe(2);

    const before = (await instances.history({ siteId: 's1', alarmId: second.alarm.id })).items
      .length;
    await instances.recordExtreme(
      second.alarm.id,
      { value: 270, phase: 'L2', at: ago(5 * 60 * 1000) },
      { transition: false },
    );
    expect(
      (await instances.history({ siteId: 's1', alarmId: second.alarm.id })).items,
    ).toHaveLength(before);
    expect((await instances.get(second.alarm.id))?.extremeValue).toBe(270);
    await instances.recordExtreme(second.alarm.id, {
      value: 275,
      phase: 'L2',
      at: ago(4 * 60 * 1000),
    });
    expect(
      (await instances.history({ siteId: 's1', alarmId: second.alarm.id })).items,
    ).toHaveLength(before + 1);

    const cleared = await instances.list('s1', {
      view: 'all',
      deviceIds: ['cnt-dev'],
      state: 'cleared',
    });
    expect(cleared.items.map((i) => i.id)).toEqual([id]);
    const unacked = await instances.list('s1', {
      view: 'all',
      deviceIds: ['cnt-dev'],
      acknowledged: false,
    });
    expect(unacked.items).toHaveLength(2);
  });

  // Started-at range (startedFrom inclusive, startedTo exclusive), used by the Alarm Summary report.
  const RANGE0 = new Date('2025-03-01T00:00:00.000Z');
  const rangeAt = (sec: number): Date => new Date(RANGE0.getTime() + sec * 1000);

  it('started range: from inclusive, to exclusive, started order, a re-armed alarm is neither skipped nor repeated', async () => {
    const mk = async (name: string, sec: number) =>
      (await instances.pickup(pick({ deviceId: `rng-${name}`, at: rangeAt(sec) }))).alarm;
    const before = await mk('before', -1);
    const first = await mk('first', 0); // exactly startedFrom: in
    const mid = await mk('mid', 10);
    const last = await mk('last', 19);
    const edge = await mk('edge', 20); // exactly startedTo: out
    // started before the range, picked up again inside it: its last pick-up is inside, its start is not
    await instances.pickup(pick({ deviceId: 'rng-before', at: rangeAt(15) }));
    // started in the range, last picked up long after it
    await instances.pickup(pick({ deviceId: 'rng-mid', at: rangeAt(5000) }));

    const filter = {
      view: 'all' as const,
      shelved: 'include' as const,
      startedFrom: rangeAt(0),
      startedTo: rangeAt(20),
    };
    const all = await instances.list('s1', filter);
    expect(all.items.map((i) => i.id)).toEqual([last.id, mid.id, first.id]);
    expect(all.next).toBeNull();
    expect(all.items.map((i) => i.id)).not.toContain(before.id);
    expect(all.items.map((i) => i.id)).not.toContain(edge.id);
    // open ended on either side
    expect(
      (
        await instances.list('s1', {
          ...filter,
          startedTo: undefined,
          deviceIds: ['rng-edge', 'rng-first'],
        })
      ).items.map((i) => i.id),
    ).toEqual([edge.id, first.id]);
    expect(
      (
        await instances.list('s1', {
          ...filter,
          startedFrom: undefined,
          deviceIds: ['rng-before', 'rng-first'],
        })
      ).items.map((i) => i.id),
    ).toEqual([first.id, before.id]);

    // page by one; the repeat pick-up of an alarm that is still to come moves its last pick-up to the front
    const p1 = await instances.list('s1', { ...filter, limit: 1 });
    expect(p1.items.map((i) => i.id)).toEqual([last.id]);
    expect(p1.next?.startedKey).toBe('2025-03-01T00:00:19.000000Z');
    await instances.pickup(pick({ deviceId: 'rng-first', at: rangeAt(9000) }));
    const p2 = await instances.list('s1', { ...filter, limit: 1, after: p1.next ?? undefined });
    expect(p2.items.map((i) => i.id)).toEqual([mid.id]);
    const p3 = await instances.list('s1', { ...filter, limit: 1, after: p2.next ?? undefined });
    expect(p3.items.map((i) => i.id)).toEqual([first.id]);
    expect(p3.next).toBeNull();
  });

  // with 3 per instant the 1000-row page boundary splits a tie group
  it.each([
    [5, 1105, '2025-06-01T00:00:00.000Z'],
    [3, 1003, '2025-09-01T00:00:00.000Z'],
  ])(
    'started range: %i alarms per instant, %i alarms across pages, in (started_at, id) order, every alarm once',
    async (perInstant, N, start) => {
      const t0 = new Date(start).getTime();
      const ids: string[] = [];
      for (let i = 0; i < N; i++) {
        // several alarms share each start instant: the id is the tie-break
        const at = new Date(t0 + Math.floor(i / perInstant) * 1000);
        ids.push((await instances.pickup(pick({ deviceId: `bulk-${t0}-${i}`, at }))).alarm.id);
      }
      const filter = {
        view: 'all' as const,
        shelved: 'include' as const,
        startedFrom: new Date(t0),
        startedTo: new Date(t0 + 1_000_000),
        limit: 1000,
      };
      const p1 = await instances.list('s1', filter);
      expect(p1.items).toHaveLength(1000);
      expect(p1.next).not.toBeNull();
      // an alarm of the next page is picked up again between the pages
      const lastId = ids[0] as string;
      await instances.pickup(pick({ deviceId: `bulk-${t0}-0`, at: new Date(t0 + 9_000_000) }));
      const p2 = await instances.list('s1', { ...filter, after: p1.next ?? undefined });
      expect(p2.next).toBeNull();
      const seen = [...p1.items, ...p2.items];
      expect(seen).toHaveLength(N);
      expect(new Set(seen.map((i) => i.id)).size).toBe(N);
      expect(new Set(seen.map((i) => i.id))).toEqual(new Set(ids));
      expect(seen.map((i) => i.id)).toContain(lastId);
      for (let i = 1; i < seen.length; i++) {
        const a = seen[i - 1] as AlarmInstanceRecord;
        const b = seen[i] as AlarmInstanceRecord;
        const d = a.startedAt.getTime() - b.startedAt.getTime();
        expect(d).toBeGreaterThanOrEqual(0); // ties: id order (engine collation), proven by once-only above
      }
    },
    120_000,
  );
});
