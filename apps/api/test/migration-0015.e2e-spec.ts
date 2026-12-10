import { ReportsCtx, newRunId, reportsEngines } from './reports-engines';

/**
 * Migration 0015 (B5.2): the one-step, data-carrying round trip from 14. The database is created at 0014 and seeded
 * with users, audit rows, alarm rules, alarms and 0014's security rows; then `up 1` adds report_run and
 * kpi_denominator, `down 1` removes only those two (every other row equals its snapshot) and `up 1` adds them again.
 * PostgreSQL always runs; SQL Server runs with MSSQL_TEST_URL (REQUIRE_MSSQL=1 makes a missing URL fail).
 */
const SNAPSHOT_TABLES = [
  'app_user',
  'audit_event',
  'alarm_rule',
  'alarm',
  'password_history',
  'login_attempt',
] as const;
const NEW_TABLES = ['report_run', 'kpi_denominator'] as const;
const NOW = new Date('2026-12-03T12:00:00.000Z');

describe.each(reportsEngines)('migration 0015 round trip from 14: $name', ({ setup }) => {
  let c: ReportsCtx;
  let userId: string;

  beforeAll(async () => {
    c = await setup({ migrateTo: 14 });
    userId = (
      await c.users.create({
        username: 'seed-admin',
        displayName: 'Seed',
        role: 'admin',
        passwordHash: 'seed-hash',
      })
    ).id;
    await c.users.create({
      username: 'seed-viewer',
      displayName: 'Seed 2',
      role: 'viewer',
      passwordHash: 'seed-hash-2',
    });
    for (const action of ['login_ok', 'login_fail', 'password_change']) {
      await c.audit.record({
        action,
        actorId: userId,
        actorName: 'seed-admin',
        targetType: 'user',
        targetId: userId,
        ip: '10.0.0.1',
      });
    }
    const rule = await c.rules.create({
      siteId: 's1',
      name: 'High voltage',
      kind: 'threshold',
      category: 'power_quality',
      priority: 'high',
      doc: {
        schemaVersion: 1,
        type: 'threshold',
        tagKey: 'v_an',
        levels: { hi: { setpoint: 253 } },
      },
      at: NOW,
    });
    await c.instances.pickup({
      siteId: 's1',
      ruleId: rule.id,
      ruleRevision: 1,
      kind: 'threshold',
      level: 'hi',
      category: 'power_quality',
      deviceId: 'mtr-10',
      tagKey: 'v_an',
      priority: 'high',
      direction: 'high',
      unit: 'V',
      setpoint: 253,
      value: 260,
      at: NOW,
    });
    // 0014's own rows
    await c.security.addPasswordHash(userId, 'hash-1');
    await c.security.addPasswordHash(userId, 'hash-2');
    await c.security.addLoginFailure('10.0.0.9', NOW);
  });
  afterAll(async () => {
    await c?.teardown();
  });

  it('up 1 adds the two tables, down 1 drops only them and leaves every seeded row equal, up 1 again', async () => {
    const snapshot: Record<string, string> = {};
    for (const t of SNAPSHOT_TABLES) snapshot[t] = await c.dump(t);
    expect(JSON.parse(snapshot.alarm_rule!)).toHaveLength(1);
    expect(JSON.parse(snapshot.alarm!)).toHaveLength(1);
    expect(JSON.parse(snapshot.password_history!)).toHaveLength(2);
    expect(JSON.parse(snapshot.audit_event!).length).toBeGreaterThanOrEqual(3);
    for (const t of NEW_TABLES) expect(await c.tableExists(t)).toBe(false); // still at 14

    c.migrate('up', 1);
    for (const t of NEW_TABLES) expect(await c.tableExists(t)).toBe(true);
    for (const t of SNAPSHOT_TABLES) expect(await c.dump(t)).toBe(snapshot[t]); // up touches no seeded row

    // the new tables are usable and the user FK cascades
    const runId = newRunId();
    await c.runs.create({
      id: runId,
      siteId: 's1',
      template: 'energy_usage',
      format: 'xlsx',
      params: '{}',
      requestedBy: userId,
      requestedAt: NOW,
    });
    await c.kpi.apply(
      [
        {
          siteId: 's1',
          id: 'tonnes',
          periodStart: NOW,
          name: 'Production',
          unit: 'tonnes',
          periodGrain: 'day',
          value: 3,
          enteredBy: 'Seed',
          enteredAt: NOW,
        },
      ],
      [],
    );
    expect(await c.count('report_run')).toBe(1);
    expect(await c.count('kpi_denominator')).toBe(1);

    c.migrate('down', 1);
    for (const t of NEW_TABLES) expect(await c.tableExists(t)).toBe(false);
    for (const t of SNAPSHOT_TABLES) expect(await c.dump(t)).toBe(snapshot[t]);
    for (const t of ['alarm_rule_w5_backup', 'site_setting', 'system_setting', 'hierarchy_node']) {
      expect(await c.tableExists(t)).toBe(true); // other tables are still there
    }
    await expect(c.runs.get(runId)).rejects.toThrow();
    await expect(c.kpi.list('s1')).rejects.toThrow();

    c.migrate('up', 1);
    for (const t of NEW_TABLES) expect(await c.tableExists(t)).toBe(true);
    expect(await c.count('report_run')).toBe(0);
    expect(await c.count('kpi_denominator')).toBe(0);
    for (const t of SNAPSHOT_TABLES) expect(await c.dump(t)).toBe(snapshot[t]);
    expect(await c.runs.get(runId)).toBeNull();
    expect(await c.kpi.list('s1')).toEqual([]);
  });
});
