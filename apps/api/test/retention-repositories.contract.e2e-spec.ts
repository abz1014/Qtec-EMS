import { AlarmPurgeRepository } from '../src/app-db/alarm-purge.repositories';
import { AlarmInstanceRepository, IncidentRepository } from '../src/app-db/alarm.repositories';
import { AppDbService } from '../src/app-db/app-db.service';
import { AuditRepository } from '../src/app-db/app.repositories';
import { MssqlAlarmPurgeRepository } from '../src/app-db/mssql-alarm-purge.repositories';
import { MssqlAlarmRepositories } from '../src/app-db/mssql-alarm.repositories';
import { MssqlAppDb } from '../src/app-db/mssql-app-db';
import { MssqlAppRepositories } from '../src/app-db/mssql-app.repositories';
import { MssqlSystemSettingRepository } from '../src/app-db/mssql-system-setting.repositories';
import { PgAlarmPurgeRepository } from '../src/app-db/pg-alarm-purge.repositories';
import { PgAlarmRepositories } from '../src/app-db/pg-alarm.repositories';
import { PgAppRepositories } from '../src/app-db/pg-app.repositories';
import { PgSystemSettingRepository } from '../src/app-db/pg-system-setting.repositories';
import { SystemSettingRepository } from '../src/app-db/system-setting.repositories';
import { AuditService } from '../src/auth/audit.service';
import { RetentionJob } from '../src/maintenance/retention.job';
import { AlarmRetentionTarget, AuditRetentionTarget } from '../src/maintenance/retention.targets';
import { SystemSettingsService } from '../src/settings/system-settings.service';
import { AppConfig } from '../src/config';
import { createFixture } from './db-fixture';
import { createMssqlFixture } from './mssql-fixture';

/**
 * Retention purge of the alarm history (B2.6c, rev3 acceptance 14): the same assertions on every engine.
 * PostgreSQL always runs (DATABASE_URL); SQL Server runs with MSSQL_TEST_URL, and REQUIRE_MSSQL=1 (api-ci job
 * app-mssql) turns a missing URL into a failure. The job is built by hand, so nothing waits for 02:00 PKT.
 */
const pgAdminDsn = process.env.DATABASE_URL;
if (!pgAdminDsn) throw new Error('DATABASE_URL must be set for e2e tests');
const mssqlAdminDsn = process.env.MSSQL_TEST_URL;
if (!mssqlAdminDsn && process.env.REQUIRE_MSSQL === '1') {
  throw new Error('REQUIRE_MSSQL=1 but MSSQL_TEST_URL is not set');
}

interface Engine {
  name: string;
  setup: () => Promise<{
    purge: AlarmPurgeRepository;
    instances: AlarmInstanceRepository;
    incidents: IncidentRepository;
    audit: AuditRepository;
    settings: SystemSettingRepository;
    /** Inserts `n` audit events stamped `at` (the repository itself always stamps now()). */
    seedAudit: (at: Date, n: number) => Promise<void>;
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
        purge: new PgAlarmPurgeRepository(db),
        instances: a.instances,
        incidents: a.incidents,
        audit: new PgAppRepositories(db).audit,
        settings: new PgSystemSettingRepository(db),
        seedAudit: async (at, n) => {
          for (let i = 0; i < n; i++) {
            await db.execute(
              `INSERT INTO audit_event (time, action, actor_name) VALUES ($1, 'seed_event', 'seed')`,
              [at],
            );
          }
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
            const a = new MssqlAlarmRepositories(db);
            return {
              purge: new MssqlAlarmPurgeRepository(db),
              instances: a.instances,
              incidents: a.incidents,
              audit: new MssqlAppRepositories(db).audit,
              settings: new MssqlSystemSettingRepository(db),
              seedAudit: async (at: Date, n: number) => {
                for (let i = 0; i < n; i++) {
                  await db.execute(
                    `INSERT INTO app.audit_event ([time], action, actor_name, detail) VALUES (@p1, 'seed_event', 'seed', '{}')`,
                    [at],
                  );
                }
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

const NOW = new Date('2026-12-09T12:00:00.000Z');
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
const NO_RULE = '00000000-0000-4000-8000-000000000000';
const ACTOR = { by: 'op', actorId: null, note: null };

describe.each(engines)('alarm retention purge: $name', ({ setup }) => {
  let teardown: () => Promise<void>;
  let purge: AlarmPurgeRepository;
  let instances: AlarmInstanceRepository;
  let incidents: IncidentRepository;
  let audit: AuditRepository;
  let job: RetentionJob;
  let seq = 0;

  /** A picked-up alarm; `cleared` and `acked` (days ago) move it on, `extra` adds transitions (days ago). */
  const seed = async (o: {
    picked: number;
    cleared?: number;
    acked?: number;
    extra?: number[];
  }): Promise<string> => {
    const r = await instances.pickup({
      siteId: 's1',
      ruleId: NO_RULE,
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
      at: ago(o.picked),
    });
    const id = r.alarm.id;
    if (o.cleared !== undefined) await instances.dropout(id, ago(o.cleared), 230);
    if (o.acked !== undefined) await instances.ack(id, { ...ACTOR, at: ago(o.acked) }, null);
    for (const d of o.extra ?? []) {
      await instances.appendTransition({
        alarmId: id,
        siteId: 's1',
        kind: 'extreme',
        value: 270,
        at: ago(d),
      });
    }
    return id;
  };
  const transitionsOf = async (id: string) =>
    (await instances.history({ siteId: 's1', alarmId: id, limit: 100 })).items.length;

  beforeAll(async () => {
    const s = await setup();
    teardown = s.teardown;
    ({ purge, instances, incidents, audit } = s);
    const settings = new SystemSettingsService(s.settings, new AuditService(audit));
    job = new RetentionJob([new AlarmRetentionTarget(purge, settings)], new AuditService(audit));
  });
  afterAll(async () => {
    await teardown?.();
  });

  it('deletes in batches: 6 old transitions with a batch of 3 take two full batches and an empty one', async () => {
    const id = await seed({ picked: 1, extra: [800, 801, 802, 803, 804, 805] });
    expect(await transitionsOf(id)).toBe(7);
    const counts = await purge.purge(ago(730), 3);
    expect(counts).toEqual({ transitions: 6, instances: 0, incidents: 0 });
    expect(await transitionsOf(id)).toBe(1);
    expect(await purge.purge(ago(730), 3)).toEqual({ transitions: 0, instances: 0, incidents: 0 });
  });

  it('rejects a batch size outside 1..5000', async () => {
    await expect(purge.purge(ago(730), 0)).rejects.toThrow(RangeError);
    await expect(purge.purge(ago(730), 5001)).rejects.toThrow(RangeError);
  });

  it('never purges an alarm that is shelved into the future, or one that belongs to an open incident', async () => {
    const shelved = await seed({ picked: 800, cleared: 790, acked: 780 });
    await instances.shelve(shelved, {
      until: new Date(NOW.getTime() + DAY),
      by: 'op',
      note: 'maintenance',
      actorId: null,
      at: ago(779),
    });
    const inOpen = await seed({ picked: 800, cleared: 790, acked: 780 });
    const open = await incidents.create({
      siteId: 's1',
      signature: 'guard-open',
      category: 'power_quality',
      title: 'open',
      startedAt: ago(800),
      maxPriority: 'high',
    });
    await incidents.attach(open.id, inOpen);
    const inClosed = await seed({ picked: 800, cleared: 790, acked: 780 });
    const closed = await incidents.create({
      siteId: 's1',
      signature: 'guard-closed',
      category: 'power_quality',
      title: 'closed',
      startedAt: ago(800),
      maxPriority: 'high',
    });
    await incidents.attach(closed.id, inClosed);
    await incidents.close(closed.id, ago(790));

    const counts = await purge.purge(ago(730));
    expect(counts.instances).toBe(1);
    expect(await instances.get(shelved)).not.toBeNull();
    expect(await instances.get(inOpen)).not.toBeNull();
    expect(await instances.get(inClosed)).toBeNull();
    // the open incident keeps its row too
    expect(await incidents.get(open.id)).not.toBeNull();
    expect(await incidents.get(closed.id)).toBeNull();
  });

  it('with the default 730 days: old transitions go, active and recent rows stay, one audit row, a rerun is a no-op', async () => {
    // A: cleared and acked long ago, nothing since -> deleted with its 3 transitions
    const a = await seed({ picked: 800, cleared: 750, acked: 740 });
    // B: cleared and acked long ago, but one transition 729 days old -> kept; its 731-day-old one is deleted
    const b = await seed({ picked: 800, cleared: 790, acked: 780, extra: [731, 729] });
    // C: cleared, never acknowledged -> kept (still needs an ack)
    const c = await seed({ picked: 800, cleared: 790 });
    // D: still active, picked up long ago -> kept
    const d = await seed({ picked: 800 });
    // E: cleared long ago, acknowledged 100 days ago -> kept (activity in the window)
    const e = await seed({ picked: 800, cleared: 790, acked: 100 });
    // F: cleared and acked in the window -> kept whole
    const f = await seed({ picked: 20, cleared: 19, acked: 18 });

    const oldIncident = await incidents.create({
      siteId: 's1',
      signature: 'old-closed',
      category: 'power_quality',
      title: 'closed long ago',
      startedAt: ago(800),
      maxPriority: 'high',
    });
    await incidents.close(oldIncident.id, ago(790));
    const newIncident = await incidents.create({
      siteId: 's1',
      signature: 'new-closed',
      category: 'power_quality',
      title: 'closed recently',
      startedAt: ago(12),
      maxPriority: 'high',
    });
    await incidents.close(newIncident.id, ago(10));
    const openIncident = await incidents.create({
      siteId: 's1',
      signature: 'old-open',
      category: 'power_quality',
      title: 'open since long ago',
      startedAt: ago(800),
      maxPriority: 'high',
    });

    // old transitions: A 3, B 4 (pickup, dropout, ack, 731), C 2, D 1, E 2 (pickup, dropout) = 12
    const outcome = await job.runOnce(NOW);
    expect(outcome).toEqual({ alarms: { transitions: 12, instances: 1, incidents: 1 } });

    expect(await instances.get(a)).toBeNull();
    expect(await instances.get(b)).not.toBeNull();
    expect(await instances.get(c)).not.toBeNull();
    expect((await instances.get(d))?.state).toBe('active');
    expect(await instances.get(e)).not.toBeNull();
    expect(await instances.get(f)).not.toBeNull();
    expect(await transitionsOf(b)).toBe(1); // only the 729-day-old one
    expect(await transitionsOf(e)).toBe(1); // only the acknowledgement 100 days ago
    expect(await transitionsOf(f)).toBe(3);
    expect(await incidents.get(oldIncident.id)).toBeNull();
    expect(await incidents.get(newIncident.id)).not.toBeNull();
    expect(await incidents.get(openIncident.id)).not.toBeNull();

    const rows = await audit.list({ actions: ['alarm_purge'], limit: 50 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'alarm_purge',
      actorName: 'retention-job',
      targetType: 'alarms',
    });
    expect(rows[0].detail).toMatchObject({
      count: 14,
      transitions: 12,
      instances: 1,
      incidents: 1,
      retentionDays: 730,
      cutoff: ago(730).toISOString(),
    });

    // idempotent: the second run deletes nothing (and still records that it ran)
    expect(await job.runOnce(NOW)).toEqual({
      alarms: { transitions: 0, instances: 0, incidents: 0 },
    });
    const again = await audit.list({ actions: ['alarm_purge'], limit: 50 });
    expect(again).toHaveLength(2);
    expect(again[0].detail).toMatchObject({ count: 0 });
    expect(await transitionsOf(b)).toBe(1);
  });
});

describe.each(engines)('audit retention purge: $name', ({ setup }) => {
  let teardown: () => Promise<void>;
  let audit: AuditRepository;
  let settingsRepo: SystemSettingRepository;
  let seedAudit: (at: Date, n: number) => Promise<void>;
  /** A fresh settings service per scenario: no 60 s cache carried over. */
  const jobFor = (): { job: RetentionJob; settings: SystemSettingsService } => {
    const svc = new AuditService(audit);
    const settings = new SystemSettingsService(settingsRepo, svc);
    return { job: new RetentionJob([new AuditRetentionTarget(audit, settings)], svc), settings };
  };
  const events = async (action: string) =>
    (await audit.list({ actions: [action], limit: 100 })).length;

  beforeAll(async () => {
    const s = await setup();
    teardown = s.teardown;
    ({ audit, seedAudit } = s);
    settingsRepo = s.settings;
  });
  afterAll(async () => {
    await teardown?.();
  });

  it('rejects a batch size outside 1..5000', async () => {
    await expect(audit.purge(ago(365), 0)).rejects.toThrow(RangeError);
    await expect(audit.purge(ago(365), 5001)).rejects.toThrow(RangeError);
  });

  it('unset (the default, null) purges nothing and writes no audit_purge row', async () => {
    await seedAudit(ago(2000), 2);
    const { job } = jobFor();
    expect(await job.runOnce(NOW)).toEqual({});
    expect(await events('seed_event')).toBe(2);
    expect(await events('audit_purge')).toBe(0);
  });

  it('at 365 days deletes older rows in batches, writes one audit_purge row after the batches, and a rerun deletes nothing', async () => {
    await seedAudit(ago(400), 4);
    await seedAudit(ago(366), 2);
    await seedAudit(ago(364), 3); // inside the window: stays
    const { job, settings } = jobFor();
    await settings.setMany([{ key: 'audit_retention_days', value: 365 }], null);

    // batches: 8 old rows (2 from the first test, 4 + 2) with a batch of 3 take two full batches and a short one
    expect(await audit.purge(ago(365), 3)).toBe(8);
    expect(await audit.purge(ago(365), 3)).toBe(0);
    await seedAudit(ago(500), 7);

    expect(await job.runOnce(NOW)).toEqual({ audit: { events: 7 } });
    expect(await events('seed_event')).toBe(3);
    const rows = await audit.list({ actions: ['audit_purge'], limit: 10 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'audit_purge',
      actorName: 'retention-job',
      targetType: 'audit',
    });
    expect(rows[0].detail).toMatchObject({
      count: 7,
      events: 7,
      retentionDays: 365,
      cutoff: ago(365).toISOString(),
    });

    // idempotent: the rerun deletes nothing, the first audit_purge row survives (it is newer than the cut-off)
    expect(await job.runOnce(NOW)).toEqual({ audit: { events: 0 } });
    expect(await events('seed_event')).toBe(3);
    const again = await audit.list({ actions: ['audit_purge'], limit: 10 });
    expect(again).toHaveLength(2);
    expect(again.map((r) => (r.detail as { count: number }).count).sort()).toEqual([0, 7]);
  });
});
