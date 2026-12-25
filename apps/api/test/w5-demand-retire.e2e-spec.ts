/* eslint-disable @typescript-eslint/no-explicit-any -- raw database rows */
/**
 * B2.6w: the W5 demand rule is migrated into the document demand rule (CLI `alarms retire-w5-demand`), then
 * retired. The same data tests run on PostgreSQL (always) and SQL Server (when MSSQL_TEST_URL is set;
 * REQUIRE_MSSQL=1 turns a missing URL into a failure). The engine tests run on PostgreSQL: the API itself does not
 * run on SQL Server yet (config.ts), so the engine path is proven there and the data path on both.
 *
 * Every database is created at migration 0012 (`migrateTo`), seeded with W5 and document demand rules and active
 * alarms, then `up 1` (0013), converted by the CLI, reverted, `down 1`, and `up 1` again.
 */
import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AlarmRuleDocSchema, CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import sql from 'mssql';
import { createApp } from '../src/app.factory';
import { BillingService } from '../src/billing/billing.service';
import { AlarmEngineService } from '../src/alarms/alarm-engine.service';
import { AppDbService } from '../src/app-db/app-db.service';
import {
  AlarmInstanceRepository,
  AlarmRuleRepository,
  type NewAlarmRuleInput,
} from '../src/app-db/alarm.repositories';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { MssqlAppDb, parseSqlServerUrl } from '../src/app-db/mssql-app-db';
import { MssqlAlarmRepositories } from '../src/app-db/mssql-alarm.repositories';
import { MssqlW5DemandRetireRepository } from '../src/app-db/mssql-w5-retire.repositories';
import { PgAlarmRepositories } from '../src/app-db/pg-alarm.repositories';
import { PgW5DemandRetireRepository } from '../src/app-db/pg-w5-retire.repositories';
import {
  W5BackupMissingError,
  type W5DemandRetireRepository,
  type W5Plan,
} from '../src/app-db/w5-retire.repositories';
import { hashToken } from '../src/auth/auth.service';
import { runCli } from '../src/cli/run';
import type { AppConfig } from '../src/config';
import { LiveRelayService } from '../src/live/live-relay.service';
import { Fixture, createFixture } from './db-fixture';
import { MssqlFixture, createMssqlFixture } from './mssql-fixture';

const pgAdminDsn = process.env.DATABASE_URL;
if (!pgAdminDsn) throw new Error('DATABASE_URL must be set for e2e tests');
const mssqlAdminDsn = process.env.MSSQL_TEST_URL;
if (!mssqlAdminDsn && process.env.REQUIRE_MSSQL === '1') {
  throw new Error('REQUIRE_MSSQL=1 but MSSQL_TEST_URL is not set');
}

type Row = Record<string, any>;
const CSRF = { [CSRF_HEADER]: CSRF_VALUE };

// ---------------------------------------------------------------------------------------------------- dialects

interface Ctx {
  name: 'postgres' | 'mssql';
  dsn: string;
  rules: AlarmRuleRepository;
  instances: AlarmInstanceRepository;
  retire: W5DemandRetireRepository;
  migrate: (direction: 'up' | 'down', steps?: number) => void;
  /** Privileged raw statements (the same text works on both engines for what the tests use). */
  all: (text: string) => Promise<Row[]>;
  exec: (text: string) => Promise<void>;
  addSite: (id: string) => Promise<void>;
  tableExists: (name: string) => Promise<boolean>;
  teardown: () => Promise<void>;
}

async function setupPg(migrateTo: number): Promise<Ctx> {
  const fx: Fixture = await createFixture(pgAdminDsn as string, { migrateTo });
  const db = new AppDbService({ databaseUrl: fx.dsn } as AppConfig);
  const alarm = new PgAlarmRepositories(db);
  const c = new Client({ connectionString: fx.dsn });
  await c.connect();
  return {
    name: 'postgres',
    dsn: fx.dsn,
    rules: alarm.rules,
    instances: alarm.instances,
    retire: new PgW5DemandRetireRepository(db),
    migrate: fx.migrate,
    all: async (text) => (await c.query(text)).rows,
    exec: async (text) => void (await c.query(text)),
    addSite: async (id) =>
      void (await c.query(`INSERT INTO site (id, name) VALUES ($1, $1)`, [id])),
    tableExists: async (name) =>
      (await c.query(`SELECT to_regclass('app.${name}') IS NOT NULL AS e`)).rows[0].e,
    teardown: async () => {
      await c.end();
      await db.onModuleDestroy();
      await fx.drop();
    },
  };
}

async function setupMssql(migrateTo: number): Promise<Ctx> {
  const fx: MssqlFixture = await createMssqlFixture(mssqlAdminDsn as string, { migrateTo });
  const db = new MssqlAppDb(fx.dsn);
  const alarm = new MssqlAlarmRepositories(db);
  const admin = new sql.ConnectionPool(parseSqlServerUrl(fx.adminDsn));
  await admin.connect();
  return {
    name: 'mssql',
    dsn: fx.dsn,
    rules: alarm.rules,
    instances: alarm.instances,
    retire: new MssqlW5DemandRetireRepository(db),
    migrate: fx.migrate,
    all: async (text) => (await admin.request().query(text)).recordset as Row[],
    exec: async (text) => void (await admin.request().query(text)),
    addSite: async (id) =>
      void (await admin
        .request()
        .query(`INSERT INTO dbo.site (id, name) VALUES ('${id}', N'${id}')`)),
    tableExists: async (name) =>
      (await admin.request().query(`SELECT OBJECT_ID(N'app.${name}') AS id`)).recordset[0].id !==
      null,
    teardown: async () => {
      await admin.close();
      await db.onModuleDestroy();
      await fx.drop();
    },
  };
}

const dialects: { name: string; setup: (migrateTo: number) => Promise<Ctx> }[] = [
  { name: 'postgres', setup: setupPg },
  ...(mssqlAdminDsn ? [{ name: 'mssql', setup: setupMssql }] : []),
];

// ------------------------------------------------------------------------------------------------------ helpers

const T = (h: number) => new Date(Date.UTC(2026, 11, 1, 12, 0, 0) - h * 3600_000);
const parseJson = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v);

/** A raw row in a form that compares equal across reads (JSON parsed, dates as ISO). */
function canon(r: Row): Row {
  const out: Row = {};
  for (const k of Object.keys(r).sort()) {
    const v = r[k];
    out[k] =
      v instanceof Date
        ? v.toISOString()
        : ['params', 'doc', 'detail', 'target_doc_before'].includes(k)
          ? (parseJson(v) ?? null)
          : v;
  }
  return out;
}
const byId = (rows: Row[]): Record<string, Row> =>
  Object.fromEntries(rows.map((r) => [String(r.id).trim(), canon(r)]));
const without = (r: Row, ...keys: string[]): Row =>
  Object.fromEntries(Object.entries(r).filter(([k]) => !keys.includes(k)));

const ruleRows = (c: Ctx) => c.all(`SELECT * FROM app.alarm_rule ORDER BY id`).then(byId);
const alarmRows = (c: Ctx) =>
  c
    .all(
      `SELECT id, rule_id, site_id, kind, level, state, device_id, cleared_at, last_value, revision, detail
         FROM app.alarm ORDER BY id`,
    )
    .then(byId);
const transitionCount = (c: Ctx) =>
  c.all(`SELECT COUNT(*) AS n FROM app.alarm_transition`).then((r) => Number(r[0]!.n));
const auditRows = (c: Ctx): Promise<Row[]> =>
  c
    .all(
      `SELECT target_id, actor_name, detail FROM app.audit_event
        WHERE action = 'alarm_rule_migrate' ORDER BY id`,
    )
    .then((rows) => rows.map((r) => ({ ...r, detail: parseJson(r.detail) })));
const backupRows = (c: Ctx) =>
  c.all(`SELECT * FROM app.alarm_rule_w5_backup ORDER BY id`).then(byId);

const w5Input = (site: string, over: Partial<NewAlarmRuleInput> = {}): NewAlarmRuleInput => ({
  siteId: site,
  name: '',
  kind: 'demand_mdi',
  category: 'energy',
  enabled: true,
  priority: 'medium',
  scopeNodeId: null,
  params: { pct: 85 },
  raiseDelayS: 5,
  clearDelayS: 30,
  doc: null,
  at: T(10),
  ...over,
});

let docSeq = 0;
const docInput = (
  site: string,
  over: { enabled?: boolean; warnPct?: number; at?: Date } = {},
): NewAlarmRuleInput => {
  const id = `d0c0d0c0-0000-4000-8000-${String(++docSeq).padStart(12, '0')}`;
  const enabled = over.enabled ?? true;
  return {
    id,
    siteId: site,
    name: 'Site demand',
    kind: 'demand_mdi',
    category: 'energy',
    enabled,
    priority: 'high',
    scopeNodeId: null,
    params: {},
    raiseDelayS: 0,
    clearDelayS: 0,
    doc: {
      schemaVersion: 1,
      id,
      siteId: site,
      type: 'demand_mdi',
      name: 'Site demand',
      enabled,
      category: 'energy',
      priority: 'high',
      scope: { kind: 'all' },
      delayOnS: 0,
      delayOffS: 0,
      ...(over.warnPct !== undefined ? { warnPct: over.warnPct } : {}),
    },
    at: over.at ?? T(20),
  };
};

const activeAlarm = (c: Ctx, site: string, ruleId: string, device = 'mtr-10') =>
  c.instances
    .pickup({
      siteId: site,
      ruleId,
      ruleRevision: 1,
      kind: 'demand_mdi',
      level: 'hi',
      category: 'energy',
      deviceId: device,
      tagKey: 'p_dmd_present',
      priority: 'medium',
      direction: 'high',
      unit: '%',
      setpoint: 85,
      value: 88,
      at: T(1),
    })
    .then((r) => r.alarm);

async function runCliOn(c: Ctx, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(
    ['alarms', 'retire-w5-demand', ...args],
    { DATABASE_URL: c.dsn, DB_ENGINE: c.name, USER: 'e2e' },
    { out: (l) => out.push(l), err: (l) => err.push(l), readPassword: async () => '' },
  );
  return { code, out, err };
}

// ------------------------------------------------------------------------------------------- the data tests

describe.each(dialects)('W5 demand retirement, data path ($name)', ({ setup }) => {
  jest.setTimeout(300_000);

  it('migrates, converts, merges every branch, reverts, goes down and up again, keeping the data', async () => {
    const c = await setup(12);
    try {
      for (const s of ['sA', 'sB', 'sC', 'sD', 'sE', 'sF']) await c.addSite(s);
      const ids: Record<string, string> = {};
      const seed = async (key: string, input: NewAlarmRuleInput) => {
        ids[key] = (await c.rules.create(input)).id;
      };
      // convertible W5 row (pct 85, enabled, name empty) plus a bystander W5 rule of another kind
      await seed('conv', w5Input('s1'));
      await seed('volt', {
        ...w5Input('s1'),
        kind: 'voltage_ln',
        category: 'power_quality',
        params: { nominalV: null, tolPct: null },
      });
      // 1a: document disabled, W5 enabled
      await seed('a_w5', w5Input('sA', { params: { pct: 85 } }));
      await seed('a_doc', docInput('sA', { enabled: false, warnPct: 99 }));
      // 1b: W5 disabled, document enabled
      await seed('b_w5', w5Input('sB', { enabled: false, params: { pct: 50 } }));
      await seed('b_doc', docInput('sB', { enabled: true, warnPct: 95 }));
      // 2: both enabled (85 and 95 give 85)
      await seed('c_w5', w5Input('sC', { params: { pct: 85 } }));
      await seed('c_doc', docInput('sC', { enabled: true, warnPct: 95 }));
      // 3: neither enabled
      await seed('d_w5', w5Input('sD', { enabled: false, params: { pct: 70 } }));
      await seed('d_doc', docInput('sD', { enabled: false, warnPct: 99 }));
      // 4: two site documents (the oldest is the target)
      await seed('e_w5', w5Input('sE', { params: { pct: 80 } }));
      await seed('e_old', docInput('sE', { enabled: true, warnPct: 95, at: T(30) }));
      await seed('e_new', docInput('sE', { enabled: true, warnPct: 70, at: T(25) }));
      // a soft deleted W5 row is never touched
      await seed('gone', w5Input('sF'));
      await c.rules.softDelete(ids.gone!, null, T(5));

      // one active alarm on each live W5 rule
      const liveKeys = ['conv', 'a_w5', 'b_w5', 'c_w5', 'd_w5', 'e_w5'];
      const siteOf: Record<string, string> = {
        conv: 's1',
        a_w5: 'sA',
        b_w5: 'sB',
        c_w5: 'sC',
        d_w5: 'sD',
        e_w5: 'sE',
      };
      for (const k of liveKeys) await activeAlarm(c, siteOf[k]!, ids[k]!);

      // ------------------------------------------------------------------------------ the snapshot before up
      const rules0 = await ruleRows(c);
      const alarms0 = await alarmRows(c);
      const transitions0 = await transitionCount(c);
      expect(Object.keys(rules0)).toHaveLength(Object.keys(ids).length);
      expect(Object.keys(alarms0)).toHaveLength(6);

      // -------------------------------------------------------------------------------- up 1: the backup table
      await expect(c.retire.listPendingSites()).rejects.toThrow(W5BackupMissingError);
      expect((await runCliOn(c)).code).toBe(1); // 0013 is not applied: a clear refusal, nothing written
      c.migrate('up', 1);
      expect(await c.tableExists('alarm_rule_w5_backup')).toBe(true);
      const live = liveKeys.map((k) => ids[k]!).sort();
      const backup1 = await backupRows(c);
      expect(Object.keys(backup1).sort()).toEqual(live); // only live W5 demand rows: not the deleted one, not volt
      const COPY = Object.keys(rules0[live[0]!]!);
      for (const id of live) {
        // every alarm_rule column is copied as it is
        expect(Object.fromEntries(COPY.map((k) => [k, backup1[id]![k]]))).toEqual(rules0[id]);
        expect(backup1[id]).toMatchObject({
          action: null,
          merged_into: null,
          target_doc_before: null,
          converted_at: null,
        });
      }
      expect(await ruleRows(c)).toEqual(rules0); // up changes nothing else

      // ---------------------------------------------------------------- convert (the CLI command, both engines)
      const run1 = await runCliOn(c);
      expect(run1.err).toEqual([]);
      expect(run1.code).toBe(0);
      expect(run1.out.at(-1)).toBe('1 converted, 5 merged, 0 site(s) failed');
      const rules1 = await ruleRows(c);

      // converted in place: same id, document set, revision + 1, enabled column = doc.enabled
      const conv = rules1[ids.conv!]!;
      expect(conv).toMatchObject({
        id: ids.conv,
        revision: rules0[ids.conv!]!.revision + 1,
        enabled: true,
        name: 'Demand vs contract MDI',
        deleted_at: null,
      });
      expect(conv.doc).toEqual({
        schemaVersion: 1,
        id: ids.conv,
        siteId: 's1',
        type: 'demand_mdi',
        name: 'Demand vs contract MDI',
        enabled: true,
        category: 'energy',
        priority: 'medium',
        scope: { kind: 'all' },
        delayOnS: 5,
        delayOffS: 30,
        warnPct: 85,
      });
      for (const r of Object.values(rules1)) {
        if (r.doc) expect(AlarmRuleDocSchema.safeParse(r.doc).success).toBe(true);
      }
      // every other column of the converted row is as it was
      expect(without(conv, 'doc', 'revision', 'updated_at', 'name')).toEqual(
        without(rules0[ids.conv!]!, 'doc', 'revision', 'updated_at', 'name'),
      );
      expect(rules1[ids.volt!]).toEqual(rules0[ids.volt!]);
      expect(rules1[ids.gone!]).toEqual(rules0[ids.gone!]);

      // the five merge branches: stored doc, enabled column, revision, audit row
      const target = (
        w5Key: string,
        docKey: string,
        enabled: boolean,
        warnPct: number | undefined,
      ) => {
        const t = rules1[ids[docKey]!]!;
        const before = rules0[ids[docKey]!]!;
        expect(t.enabled).toBe(enabled);
        expect(t.doc.enabled).toBe(enabled);
        expect(t.doc.warnPct).toBe(warnPct);
        expect(t.doc).not.toHaveProperty('highPct');
        expect(t.revision).toBe(before.revision + 1);
        expect(without(t.doc, 'enabled', 'warnPct')).toEqual(
          without(before.doc, 'enabled', 'warnPct'),
        );
        const w5 = rules1[ids[w5Key]!]!;
        expect(w5.deleted_at).not.toBeNull();
        expect(w5.doc).toBeNull();
        expect(w5.revision).toBe(rules0[ids[w5Key]!]!.revision + 1);
      };
      target('a_w5', 'a_doc', true, 85); // 1a: the disabled document carries the enabled W5 setpoint
      target('b_w5', 'b_doc', true, 95); // 1b: the document keeps its own setpoint
      target('c_w5', 'c_doc', true, 85); // 2: the lower of 85 and 95
      // 3: neither enabled: the document is not written at all and stays disabled
      expect(rules1[ids.d_doc!]).toEqual(rules0[ids.d_doc!]);
      expect(rules1[ids.d_doc!]!.enabled).toBe(false);
      expect(rules1[ids.d_w5!]!.deleted_at).not.toBeNull();
      target('e_w5', 'e_old', true, 80); // 4: the oldest document is the target (80 is lower than 95)
      expect(rules1[ids.e_new!]).toEqual(rules0[ids.e_new!]); // the other site document is untouched

      const audit = await auditRows(c);
      expect(audit).toHaveLength(6);
      expect(audit.every((a) => a.actor_name === 'cli:e2e')).toBe(true);
      const caseOf = (id: string) => audit.find((a) => a.target_id === id)!.detail;
      expect(caseOf(ids.conv!)).toMatchObject({
        action: 'converted',
        case: 'converted',
        siteId: 's1',
      });
      expect(caseOf(ids.a_doc!)).toMatchObject({ case: 'merged_w5_only', w5RuleId: ids.a_w5 });
      expect(caseOf(ids.b_doc!)).toMatchObject({ case: 'merged_doc_only' });
      expect(caseOf(ids.c_doc!)).toMatchObject({
        case: 'merged_both',
        before: { warnPct: 95, enabled: true },
        after: { warnPct: 85, enabled: true },
      });
      expect(caseOf(ids.d_doc!)).toMatchObject({ case: 'merged_neither' });
      expect(caseOf(ids.e_old!)).toMatchObject({
        case: 'merged_both',
        otherDocumentRules: [ids.e_new],
      });

      // the backup rows keep the raw copies of the targets and the actions
      const backup2 = await backupRows(c);
      expect(backup2[ids.conv!]).toMatchObject({ action: 'converted', merged_into: null });
      for (const [w5Key, docKey] of [
        ['a_w5', 'a_doc'],
        ['b_w5', 'b_doc'],
        ['c_w5', 'c_doc'],
        ['d_w5', 'd_doc'],
        ['e_w5', 'e_old'],
      ] as const) {
        const b = backup2[ids[w5Key]!]!;
        const before = rules0[ids[docKey]!]!;
        expect(b).toMatchObject({
          action: 'merged',
          merged_into: ids[docKey],
          target_enabled_before: before.enabled,
          target_revision_before: before.revision,
          target_updated_at_before: before.updated_at,
        });
        expect(b.target_doc_before).toEqual(before.doc);
      }

      // alarms: the data path never touches them (the engine closes the merged ones, see the engine tests)
      expect(await alarmRows(c)).toEqual(alarms0);
      expect(await transitionCount(c)).toBe(transitions0);

      // a second convert changes nothing
      const run2 = await runCliOn(c);
      expect(run2.code).toBe(0);
      expect(run2.out.at(-1)).toBe('0 converted, 0 merged, 0 site(s) failed');
      expect(await ruleRows(c)).toEqual(rules1);
      expect(await backupRows(c)).toEqual(backup2);
      expect(await auditRows(c)).toHaveLength(6);

      // ---------------------------------------------------------------------------------- revert, then down 1
      expect((await runCliOn(c, '--revert')).code).toBe(0);
      c.migrate('down', 1);
      expect(await c.tableExists('alarm_rule_w5_backup')).toBe(false);
      // every pre-existing alarm_rule row equals its snapshot column for column
      expect(await ruleRows(c)).toEqual(rules0);
      // alarms: the same rows (id, rule, site), no duplicates, no new transition, none closed
      const alarmsDown = await alarmRows(c);
      expect(alarmsDown).toEqual(alarms0);
      expect(Object.keys(alarmsDown)).toHaveLength(6);
      expect(await transitionCount(c)).toBe(transitions0);
      expect(await auditRows(c)).toHaveLength(6); // the audit trail is history: it stays

      // ---------------------------------------------------------------------------------- up 1 again: same result
      c.migrate('up', 1);
      expect(await backupRows(c)).toEqual(backup1);
      const run3 = await runCliOn(c);
      expect(run3.code).toBe(0);
      expect(run3.out.at(-1)).toBe('1 converted, 5 merged, 0 site(s) failed');
      const rules3 = await ruleRows(c);
      // the same result as the first run, but for the time the converter ran
      expect(Object.keys(rules3)).toEqual(Object.keys(rules1));
      for (const id of Object.keys(rules1)) {
        expect(without(rules3[id]!, 'updated_at', 'deleted_at')).toEqual(
          without(rules1[id]!, 'updated_at', 'deleted_at'),
        );
        expect(rules3[id]!.deleted_at === null).toBe(rules1[id]!.deleted_at === null);
      }
      expect(await alarmRows(c)).toEqual(alarms0);
      // and once more: nothing changes
      expect((await runCliOn(c)).out.at(-1)).toBe('0 converted, 0 merged, 0 site(s) failed');
      expect(await ruleRows(c)).toEqual(rules3);
    } finally {
      await c.teardown();
    }
  });

  it('keeps a setpoint edited after the conversion when --revert runs before the down', async () => {
    const c = await setup(12);
    try {
      const id = (await c.rules.create(w5Input('s1', { params: { pct: 85 } }))).id;
      const rules0 = await ruleRows(c);
      c.migrate('up', 1);
      expect((await runCliOn(c)).code).toBe(0);
      // the user edits the converted rule: the setpoint goes to 92 and a highPct is added
      const cur = (await c.rules.get(id))!;
      const edited = { ...(cur.doc as Row), warnPct: 92, highPct: 100 };
      await c.rules.update(id, { doc: edited }, cur.revision, new Date());
      expect((await runCliOn(c, '--revert')).code).toBe(0);
      c.migrate('down', 1);
      const back = (await ruleRows(c))[id]!;
      // the W5 row is back (doc NULL); the changed setpoint is kept, the document-only highPct is lost (documented)
      expect(back.doc).toBeNull();
      expect(back.params).toEqual({ pct: 92 });
      expect(without(back, 'params')).toEqual(without(rules0[id]!, 'params'));
    } finally {
      await c.teardown();
    }
  });

  it('a site whose rule cannot be converted is left exactly as it was and reported; other sites convert', async () => {
    const c = await setup(12);
    try {
      await c.addSite('sBad');
      const good = (await c.rules.create(w5Input('s1'))).id;
      const bad = (await c.rules.create(w5Input('sBad', { params: { pct: 0.5 } }))).id;
      c.migrate('up', 1);
      const before = await ruleRows(c);
      const run = await runCliOn(c);
      expect(run.code).toBe(1);
      expect(run.err.join('\n')).toMatch(
        /site "sBad" left unconverted: .*0\.5 % is outside 1 to 1000/,
      );
      const after = await ruleRows(c);
      expect(after[bad]).toEqual(before[bad]);
      expect(after[good]!.doc).not.toBeNull();
      const backup = await backupRows(c);
      expect(backup[bad]).toMatchObject({ action: null });
      expect(backup[good]).toMatchObject({ action: 'converted' });
      expect((await auditRows(c)).map((a) => a.target_id)).toEqual([good]);
    } finally {
      await c.teardown();
    }
  });

  it('a transaction that fails part-way writes nothing for the site (rules, backup and audit)', async () => {
    const c = await setup(12);
    try {
      await c.addSite('sX');
      const id = (await c.rules.create(w5Input('sX'))).id;
      c.migrate('up', 1);
      // an edit after `up`: a successful run would copy it into the backup; the failed one must not
      await c.rules.update(id, { priority: 'high' }, null, new Date());
      const before = await ruleRows(c);
      const backup0 = await backupRows(c);
      expect(backup0[id]!.priority).toBe('medium');
      // a plan that merges into a rule that does not exist: the first writes happen, then the repository throws
      const plan: W5Plan = {
        ok: true,
        action: 'merged',
        targetId: '99999999-9999-4999-8999-999999999999',
        doc: { schemaVersion: 1 },
        enabled: true,
        detail: {},
      };
      await expect(
        c.retire.convertSite('sX', () => plan, { at: new Date(), actorName: 'cli:t' }),
      ).rejects.toThrow(/changed during the merge/);
      expect(await ruleRows(c)).toEqual(before);
      expect(await backupRows(c)).toEqual(backup0);
      expect(await auditRows(c)).toEqual([]);
    } finally {
      await c.teardown();
    }
  });
});

// ----------------------------------------------------------------------------- the engine tests (PostgreSQL)

describe('W5 demand retirement, engine path (postgres)', () => {
  jest.setTimeout(300_000);
  const MDI = 1000;
  // the meter's template unit is W (p_total), so the engine scales the demand reading by 0.001 to kW
  const snapshot = (kw: number) =>
    JSON.stringify({
      devices: {
        'mtr-10': {
          online: true,
          tags: { p_dmd_present: { value: kw * 1000, quality: 'good', time: 'T', age_ms: 1 } },
        },
      },
    });

  interface Rig {
    c: Ctx;
    app: NestFastifyApplication;
    host: AlarmEngineService;
    get: (url: string) => Promise<{ status: number; body: any }>;
    post: (url: string, body: unknown) => Promise<{ status: number; body: any }>;
    cycle: (kw: number, n?: number) => Promise<void>;
    close: () => Promise<void>;
  }

  /** A PG database at 0012 with the site tree and contract MDI; `prepare` seeds rules and alarms; then 0013 and the API. */
  async function rig(prepare: (c: Ctx) => Promise<void>, seeded = true): Promise<Rig> {
    const c = await setupPg(12);
    let app: NestFastifyApplication | undefined;
    try {
      await c.exec(`INSERT INTO app.hierarchy_node
          (site_id, id, parent_id, kind, name, device_id, is_total, sort_order, path, depth)
        VALUES ('s1', 'root', NULL, 'site', 'Site', NULL, false, 0, '/root/', 0),
               ('s1', 'inc', 'root', 'meter', 'Incomer', 'mtr-10', true, 0, '/root/inc/', 1)`);
      // the meter reports the demand tag; an existing site has its default rules seeded already
      await c.exec(
        `INSERT INTO tag (device_id, key, unit, is_counter, meta) VALUES ('mtr-10', 'p_dmd_present', 'kW', false, '{}')`,
      );
      if (seeded) {
        await c.exec(
          `INSERT INTO app.site_setting (site_id, key, value) VALUES ('s1', 'alarm_rules_seeded', '{"v": 1}')`,
        );
      }
      await prepare(c);
      c.migrate('up'); // 0013 and everything after it (the API reads app.device_retirement, 0017)
      app = await createApp({
        databaseUrl: c.dsn,
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'on',
        liveUrl: undefined,
        alarmEvalMs: 0,
      });
      // set on the bill page's service, never as the setting: the engine must read the sanctioned load
      const billing = app.get(BillingService);
      const [connection] = (await billing.get('s1')).connections;
      await billing.addLoad(
        's1',
        connection!.id,
        { revision: connection!.revision, startDate: null, kw: MDI },
        null,
      );
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
      const u = await app.get(UserRepository).create({
        username: 'u-engineer',
        displayName: 'e',
        role: 'engineer',
        passwordHash: '!',
      });
      const token = randomBytes(32).toString('base64url');
      await app.get(SessionRepository).create({
        tokenHash: hashToken(token),
        userId: u.id,
        expiresAt: new Date(Date.now() + 3_600_000),
        ip: null,
        userAgent: null,
      });
      const host = app.get(AlarmEngineService);
      const relay = app.get(LiveRelayService);
      await host.ready;
      const clock = { t: Date.now() };
      host.now = () => clock.t;
      const a = app;
      const call = async (method: 'GET' | 'POST', url: string, body?: unknown) => {
        const res = await a.inject({
          method,
          url: `/api/v1${url}`,
          headers: { ...CSRF, cookie: `${SESSION_COOKIE}=${token}` },
          ...(body === undefined ? {} : { payload: body as object }),
        });
        return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
      };
      return {
        c,
        app: a,
        host,
        get: (url) => call('GET', url),
        post: (url, body) => call('POST', url, body),
        cycle: async (kw, n = 1) => {
          for (let i = 0; i < n; i++) {
            relay.onMessage('snapshot', snapshot(kw));
            clock.t += 1000;
            await host.tick(clock.t);
            await host.flush();
          }
        },
        close: async () => {
          host.now = () => Date.now();
          await a.close();
          await c.teardown();
        },
      };
    } catch (err) {
      await app?.close();
      await c.teardown();
      throw err;
    }
  }

  it('converted case: the active W5 alarm carries on, with no new transition and the same counts', async () => {
    let w5Id = '';
    let alarmId = '';
    const r = await rig(async (c) => {
      w5Id = (await c.rules.create(w5Input('s1', { params: { pct: 85 } }))).id;
      alarmId = (await activeAlarm(c, 's1', w5Id)).id;
    });
    try {
      await r.cycle(880, 2);
      const counts0 = (await r.get('/alarms/counts?siteId=s1')).body;
      expect(await r.c.all(`SELECT id, state FROM app.alarm WHERE kind = 'demand_mdi'`)).toEqual([
        { id: alarmId, state: 'active' },
      ]);
      const transitions0 = await transitionCount(r.c);

      // the converter runs against the live database, then the engine reloads its rules
      const run = await runCliOn(r.c);
      expect(run.code).toBe(0);
      expect(run.out.at(-1)).toBe('1 converted, 0 merged, 0 site(s) failed');
      await r.host.requestRebuild();
      await r.cycle(880, 2);

      expect(await r.c.all(`SELECT id, state FROM app.alarm WHERE kind = 'demand_mdi'`)).toEqual([
        { id: alarmId, state: 'active' },
      ]);
      expect(await transitionCount(r.c)).toBe(transitions0);
      expect((await r.get('/alarms/counts?siteId=s1')).body).toEqual(counts0);
      // the rule list: one document demand rule, no legacy demand rule
      const legacy = (await r.get('/alarms/rules?siteId=s1')).body.rules;
      expect(legacy.map((x: Row) => x.kind)).not.toContain('demand_mdi');
      const all = (await r.get('/alarms/rules?siteId=s1&include=all')).body.rules.filter(
        (x: Row) => x.type === 'demand_mdi',
      );
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ id: w5Id, legacy: false, revision: 2 });
      expect(all[0].unresolvedReason).toBeUndefined();
    } finally {
      await r.close();
    }
  });

  it('merged case: the W5 alarm drops out once with "rule removed"; the document rule raises its own; one active demand alarm', async () => {
    let w5Id = '';
    let docId = '';
    let alarmId = '';
    const r = await rig(async (c) => {
      w5Id = (await c.rules.create(w5Input('s1', { params: { pct: 85 } }))).id;
      docId = (await c.rules.create(docInput('s1', { enabled: true, warnPct: 95 }))).id;
      alarmId = (await activeAlarm(c, 's1', w5Id)).id;
    });
    try {
      await r.cycle(880, 2);
      expect(await r.c.all(`SELECT id, state FROM app.alarm WHERE kind = 'demand_mdi'`)).toEqual([
        { id: alarmId, state: 'active' },
      ]);

      expect((await runCliOn(r.c)).code).toBe(0);
      await r.host.requestRebuild();
      await r.cycle(880, 3);

      const w5Alarm = (
        await r.c.all(`SELECT id, state, detail FROM app.alarm WHERE id = '${alarmId}'`)
      )[0]!;
      expect(w5Alarm.state).toBe('cleared');
      expect(w5Alarm.detail).toMatchObject({ clearReason: 'rule_removed' }); // not a recovery
      const drops = await r.c.all(
        `SELECT kind FROM app.alarm_transition WHERE alarm_id = '${alarmId}' AND kind = 'dropout'`,
      );
      expect(drops).toHaveLength(1);
      // the document rule took the lower setpoint (85) and raised its own alarm: one active demand alarm
      const active = await r.c.all(
        `SELECT rule_id FROM app.alarm WHERE kind = 'demand_mdi' AND state = 'active'`,
      );
      expect(active).toEqual([{ rule_id: docId }]);
      const doc = (await r.c.all(`SELECT doc FROM app.alarm_rule WHERE id = '${docId}'`))[0]!;
      expect(doc.doc.warnPct).toBe(85);
      // nothing reads as "restored": the only cleared demand alarm is the W5 one, closed as rule_removed, and
      // no comm-loss row exists
      const cleared = await r.c.all(
        `SELECT id, detail FROM app.alarm WHERE kind = 'demand_mdi' AND state = 'cleared'`,
      );
      expect(cleared.map((x) => x.id)).toEqual([alarmId]);
      expect(await r.c.all(`SELECT 1 FROM app.alarm WHERE kind = 'comm_loss'`)).toEqual([]);
    } finally {
      await r.close();
    }
  });

  it('the engine loads the converted rule (no invalid document) and raises one alarm at 86 % after the delay', async () => {
    let w5Id = '';
    const r = await rig(async (c) => {
      w5Id = (await c.rules.create(w5Input('s1', { params: { pct: 85 }, raiseDelayS: 3 }))).id;
    });
    try {
      expect((await runCliOn(r.c)).code).toBe(0);
      const warn = jest.spyOn((r.host as any).log, 'warn').mockImplementation(() => undefined);
      await r.host.requestRebuild();
      expect(warn.mock.calls.map((x) => String(x[0])).join('\n')).not.toMatch(/invalid document/);
      await r.cycle(860, 2);
      expect(await r.c.all(`SELECT 1 FROM app.alarm WHERE kind = 'demand_mdi'`)).toEqual([]);
      await r.cycle(860, 4);
      const rows = await r.c.all(
        `SELECT rule_id, level, threshold FROM app.alarm WHERE kind = 'demand_mdi'`,
      );
      expect(rows).toEqual([{ rule_id: w5Id, level: 'hi', threshold: 85 }]);
    } finally {
      await r.close();
    }
  });

  it('an unseeded site with a live W5 demand row keeps one demand rule through the API seed and the converter', async () => {
    // No alarm_rules_seeded marker: the API seeds the site's defaults when it starts. It must not add a document demand
    // rule next to the W5 row (before the fix the converter then merged them and left two live demand rules).
    let w5Id = '';
    const r = await rig(async (c) => {
      w5Id = (await c.rules.create(w5Input('s1', { params: { pct: 85 } }))).id;
    }, false);
    try {
      // the seed has run (the engine loaded the site, and the list read seeds too)
      await r.get('/alarms/rules?siteId=s1&include=all');
      const run = await runCliOn(r.c);
      expect(run.code).toBe(0);
      expect(run.out.at(-1)).toBe('1 converted, 0 merged, 0 site(s) failed');
      const live = await r.c.all(
        `SELECT id FROM app.alarm_rule WHERE kind = 'demand_mdi' AND deleted_at IS NULL AND NOT is_system_override`,
      );
      expect(live).toEqual([{ id: w5Id }]);
      const listed = (await r.get('/alarms/rules?siteId=s1&include=all')).body.rules.filter(
        (x: Row) => x.type === 'demand_mdi',
      );
      expect(listed).toHaveLength(1);
    } finally {
      await r.close();
    }
  });

  it('a legacy demand POST returns 400 after the retirement; a document demand POST works; the W5 list has four kinds', async () => {
    const r = await rig(async () => undefined, false);
    try {
      const legacy = await r.post('/alarms/rules', {
        kind: 'demand_mdi',
        priority: 'medium',
        siteId: 's1',
      });
      expect(legacy.status).toBe(400);
      expect(JSON.stringify(legacy.body)).toMatch(/rule document/);
      const doc = await r.post('/alarms/rules', {
        type: 'demand_mdi',
        name: 'Second demand',
        priority: 'low',
        siteId: 's1',
      });
      expect(doc.status).toBe(201);
      // a fresh site is seeded with the four W5 rules and one document demand rule (plus the one just created)
      const all = (await r.get('/alarms/rules?siteId=s1&include=all')).body.rules.filter(
        (x: Row) => !x.builtIn,
      );
      expect(all.filter((x: Row) => x.type === 'demand_mdi' && !x.legacy)).toHaveLength(2);
      expect(
        all
          .filter((x: Row) => x.legacy)
          .map((x: Row) => x.type)
          .sort(),
      ).toEqual(['comm_loss', 'frequency', 'power_factor', 'voltage_ln']);
      const w5 = (await r.get('/alarms/rules?siteId=s1')).body.rules;
      expect(w5.map((x: Row) => x.kind).sort()).toEqual([
        'comm_loss',
        'frequency',
        'power_factor',
        'voltage_ln',
      ]);
    } finally {
      await r.close();
    }
  });
});
