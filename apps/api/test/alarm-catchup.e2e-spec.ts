import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { AlarmEngineService, HEARTBEAT_KEY } from '../src/alarms/alarm-engine.service';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const M = 60_000;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

/**
 * D-3: the engine evaluates the rules over the time it was not running, from stored sample_1m. Each scenario is a
 * restart of the whole API on the same database: the previous app is closed, the stored sign of life and the
 * history of the "outage" are set, a new app starts and catches up.
 */
describe('alarm catch-up after a stop (e2e)', () => {
  let fixture: Fixture;
  let pg: Client;
  let app: NestFastifyApplication | undefined;
  let host: AlarmEngineService;
  let tagId = 0;
  let ruleId = '';
  let engineerToken = '';
  /** Start of the current minute: every scenario hangs its history off it. */
  const B = Math.floor(Date.now() / M) * M;

  const start = async (): Promise<void> => {
    await stop();
    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      liveUrl: undefined,
      alarmEvalMs: 0,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    host = app.get(AlarmEngineService);
    await host.ready;
  };
  const stop = async (): Promise<void> => {
    await app?.close();
    app = undefined;
  };
  /** The stop of the previous run: the engine's last sign of life. A clean close writes `now`, so set it after. */
  const setAlive = async (at: number | null) => {
    // the previous run's own rows (its start notice) are newer than the sign of life we put back: forget them
    await pg.query(`DELETE FROM app.alarm WHERE started_at >= to_timestamp($1 / 1000.0)`, [B]);
    await setAliveRaw(at);
  };
  const setAliveRaw = (at: number | null) =>
    at === null
      ? pg.query(`DELETE FROM app.site_setting WHERE key = $1`, [HEARTBEAT_KEY])
      : pg.query(
          `INSERT INTO app.site_setting (site_id, key, value) VALUES ('s1', $1, $2::jsonb)
           ON CONFLICT (site_id, key) DO UPDATE SET value = EXCLUDED.value`,
          [HEARTBEAT_KEY, JSON.stringify({ v: at })],
        );
  /** One stored minute per entry: `agoMin` minutes before B, value `v`. */
  const store = async (rows: [agoMin: number, v: number][]): Promise<void> => {
    if (rows.length === 0) return;
    await pg.query(
      `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
       SELECT to_timestamp(($1::bigint - a * 60000) / 1000.0), $2, v, v, v, 30, 30, 0
         FROM unnest($3::int[], $4::float8[]) AS r(a, v)`,
      [B, tagId, rows.map((r) => r[0]), rows.map((r) => r[1])],
    );
  };
  /** Values by minute ago from `from` down to `to` (inclusive), constant. */
  const span = (from: number, to: number, v: number): [number, number][] =>
    Array.from({ length: from - to + 1 }, (_, i) => [from - i, v]);
  /** Gives one stored minute a lowest and highest reading of its own (the average stays). */
  const extremes = (agoMin: number, min: number, max: number) =>
    pg.query(
      `UPDATE sample_1m SET min = $3, max = $4
        WHERE tag_id = $2 AND bucket = to_timestamp(($1::bigint - $5 * 60000) / 1000.0)`,
      [B, tagId, min, max, agoMin],
    );
  const alarms = async () =>
    (
      await pg.query(
        `SELECT id, state, level, started_at, cleared_at, extreme_value, detail, priority
           FROM app.alarm WHERE rule_id = $1 ORDER BY started_at`,
        [ruleId],
      )
    ).rows as Body[];
  const transitions = async (id: string) =>
    (
      await pg.query(
        `SELECT kind FROM app.alarm_transition WHERE alarm_id = $1 ORDER BY time, id`,
        [id],
      )
    ).rows.map((r: Body) => r.kind as string);
  const reset = async () => {
    await stop();
    await pg.query('TRUNCATE app.alarm CASCADE');
    await pg.query('DELETE FROM app.incident');
    await pg.query('DELETE FROM sample_1m');
  };

  beforeAll(async () => {
    fixture = await createFixture(adminDsn as string);
    pg = new Client({ connectionString: fixture.dsn });
    await pg.connect();
    tagId = (
      await pg.query(
        `INSERT INTO tag (device_id, key, unit, is_counter, meta) VALUES ('mtr-10', 'v_an', 'V', false, '{}')
         RETURNING id`,
      )
    ).rows[0].id;
    // first start of this install: no sign of life stored, nothing to catch up
    await start();
    const user = await app!.get(UserRepository).create({
      username: 'eng',
      displayName: 'eng',
      role: 'engineer',
      passwordHash: '!',
    });
    engineerToken = randomBytes(32).toString('base64url');
    await app!.get(SessionRepository).create({
      tokenHash: hashToken(engineerToken),
      userId: user.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      ip: null,
      userAgent: null,
    });
    const res = await app!.inject({
      method: 'POST',
      url: '/api/v1/alarms/rules',
      headers: { [CSRF_HEADER]: CSRF_VALUE, cookie: `${SESSION_COOKIE}=${engineerToken}` },
      payload: {
        type: 'threshold',
        siteId: 's1',
        name: 'High L1 voltage',
        priority: 'high',
        tagKey: 'v_an',
        levels: { hi: { setpoint: 250, priority: 'high' } },
        scope: { kind: 'devices', ids: ['mtr-10'] },
        delayOnS: 0,
        delayOffS: 0,
      },
    });
    expect(res.statusCode).toBe(201);
    ruleId = (JSON.parse(res.body) as Body).id;
    expect(host.lastCatchUp).toBeUndefined();
  });

  afterEach(reset);

  afterAll(async () => {
    await stop();
    await pg?.end();
    await fixture?.drop();
  });

  it('writes a sign of life that the next start can read', async () => {
    await start();
    await host.writeHeartbeat(B);
    const r = await pg.query(`SELECT value FROM app.site_setting WHERE key = $1`, [HEARTBEAT_KEY]);
    expect(r.rows[0].value).toEqual({ v: B });
  });

  it('raises a breach that happened while the API was down, at its real start time, once', async () => {
    await store([...span(60, 31, 200), ...span(30, 1, 270)]);
    await setAlive(B - 45 * M + 10_000);
    await start();
    // the seeded built-in rules read the same tag and raise their own rows from the same history
    expect(host.lastCatchUp!.raised).toBeGreaterThanOrEqual(1);
    expect(host.lastCatchUp!.rules).toBeGreaterThanOrEqual(1);
    await host.flush();
    const rows = await alarms();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      state: 'active',
      level: 'hi',
      priority: 'high',
      extreme_value: 270,
    });
    expect(new Date(rows[0].started_at).getTime()).toBe(B - 30 * M);
    expect(rows[0].detail).toMatchObject({
      ruleName: 'High L1 voltage',
      foundOnCatchUp: true,
      catchUpWindow: {
        from: new Date(B - 44 * M).toISOString(),
        to: expect.any(String),
      },
    });
    expect(await transitions(rows[0].id)).toEqual(['pickup']);
    const live = host.engine.snapshots().find((s) => s.ruleId.length > 0 && s.level === 'hi');
    expect(live).toMatchObject({ state: 'active_unacked', occurrences: 1 });
  });

  it('a one-minute spike the average hides is found from the stored max (F-9a)', async () => {
    await store(span(30, 1, 200));
    await extremes(20, 195, 270);
    await setAlive(B - 45 * M + 10_000);
    await start();
    await host.flush();
    const rows = await alarms();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: 'cleared', extreme_value: 270 });
    expect(new Date(rows[0].started_at).getTime()).toBe(B - 20 * M);
    expect(new Date(rows[0].cleared_at).getTime()).toBe(B - 19 * M);
    expect(rows[0].detail).toMatchObject({ foundOnCatchUp: true });
  });

  it('an alarm open before the stop is continued, not raised again', async () => {
    // first run: the breach is found and stored
    await store(span(30, 1, 270));
    await setAlive(B - 45 * M);
    await start();
    await host.flush();
    const first = await alarms();
    expect(first).toHaveLength(1);
    const total = async () => (await pg.query('SELECT count(*) AS n FROM app.alarm')).rows[0].n;
    const before = await total();
    await stop();
    // second stop: 10 minutes down while it is still over the limit
    await store(span(0, 0, 275));
    await setAlive(B - 10 * M);
    await start();
    await host.flush();
    const rows = await alarms();
    expect(await total()).toBe(before); // no row of any rule was added by the second catch-up
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(first[0].id);
    expect(rows[0].state).toBe('active');
    expect(new Date(rows[0].started_at).getTime()).toBe(B - 30 * M);
    expect(await transitions(rows[0].id)).toEqual(expect.arrayContaining(['pickup']));
    expect((await transitions(rows[0].id)).filter((k) => k === 'pickup')).toHaveLength(1);
  });

  it('a breach that ended during the gap is stored raised and cleared, with both real times', async () => {
    await store([...span(60, 31, 200), ...span(29, 25, 270), ...span(24, 1, 200)]);
    await setAlive(B - 45 * M + 10_000);
    await start();
    expect(host.lastCatchUp!.raised).toBeGreaterThanOrEqual(1);
    expect(host.lastCatchUp!.cleared).toBeGreaterThanOrEqual(1);
    await host.flush();
    const rows = await alarms();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: 'cleared', extreme_value: 270 });
    expect(new Date(rows[0].started_at).getTime()).toBe(B - 29 * M);
    expect(new Date(rows[0].cleared_at).getTime()).toBe(B - 24 * M);
    expect(rows[0].detail).toMatchObject({ foundOnCatchUp: true });
    expect(await transitions(rows[0].id)).toEqual(expect.arrayContaining(['pickup', 'dropout']));
  });

  it('clears an alarm that was open before the stop when the value came back during the gap', async () => {
    await store(span(30, 1, 270));
    await setAlive(B - 45 * M);
    await start();
    await host.flush();
    const [open] = await alarms();
    await stop();
    // down again; meanwhile it went back to normal at 10 minutes ago
    await pg.query('DELETE FROM sample_1m');
    await store([...span(30, 11, 270), ...span(10, 1, 200)]);
    await setAlive(B - 20 * M);
    await start();
    await host.flush();
    const rows = await alarms();
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(open.id);
    expect(rows[0].state).toBe('cleared');
    expect(new Date(rows[0].cleared_at).getTime()).toBe(B - 10 * M);
  });

  it('a restart with a stale sign of life does not raise the same breach twice (review A, items 2 and 3)', async () => {
    await store([...span(60, 31, 200), ...span(29, 25, 270), ...span(24, 1, 200)]);
    await setAlive(B - 45 * M + 10_000);
    await start();
    await host.flush();
    const first = await alarms();
    expect(first).toHaveLength(1);
    // acknowledged and cleared: nothing restores it, only the stored row shows it exists
    await pg.query(
      `UPDATE app.alarm SET acknowledged_at = now(), acknowledged_by = 'x' WHERE id = $1`,
      [first[0].id],
    );
    const total = async () => (await pg.query('SELECT count(*) AS n FROM app.alarm')).rows[0].n;
    const before = await total();
    await stop();
    // the stop time was lost (crash): the old value is back, the history is the same
    await setAlive(B - 45 * M + 10_000);
    await start();
    await host.flush();
    expect(await total()).toBe(before);
    expect(await alarms()).toHaveLength(1);
  });

  it('two occurrences of the same rule in one gap are stored as two rows with their own times (review F1)', async () => {
    await store([
      ...span(60, 41, 200),
      ...span(40, 38, 270),
      ...span(37, 33, 200),
      ...span(32, 30, 270),
      ...span(29, 1, 200),
    ]);
    await setAlive(B - 45 * M + 10_000);
    await start();
    await host.flush();
    const rows = await alarms();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => new Date(r.started_at).getTime())).toEqual([B - 40 * M, B - 32 * M]);
    expect(rows.map((r) => new Date(r.cleared_at).getTime())).toEqual([B - 37 * M, B - 29 * M]);
    expect(rows.map((r) => r.state)).toEqual(['cleared', 'cleared']);
    // the first one is acknowledged by the system when the second picks up (as live)
    for (const r of rows)
      expect(await transitions(r.id)).toEqual(expect.arrayContaining(['pickup', 'dropout']));
  });

  it('after a kill in the middle of the apply, a restart stores what is missing and nothing twice (round 3, item 5)', async () => {
    await store([
      ...span(60, 41, 200),
      ...span(40, 38, 270),
      ...span(37, 33, 200),
      ...span(32, 30, 270),
      ...span(29, 1, 200),
    ]);
    await setAlive(B - 45 * M + 10_000);
    await start();
    await host.flush();
    expect(await alarms()).toHaveLength(2);
    await stop();
    // the killed run had stored the first occurrence only (its stop time never moved)
    await pg.query(
      `DELETE FROM app.alarm WHERE id = (SELECT id FROM app.alarm WHERE rule_id = $1 ORDER BY started_at DESC LIMIT 1)`,
      [ruleId],
    );
    await setAlive(B - 45 * M + 10_000);
    await start();
    await host.flush();
    const rows = await alarms();
    expect(rows.map((r) => new Date(r.started_at).getTime())).toEqual([B - 40 * M, B - 32 * M]);
    await stop();
    // and a third start with the same stop time adds nothing
    await setAlive(B - 45 * M + 10_000);
    await start();
    await host.flush();
    expect(await alarms()).toHaveLength(2);
  });

  it('a repeat run over an alarm that began before its window does not add an overlapping row (G2)', async () => {
    await store([...span(60, 41, 200), ...span(40, 6, 270), ...span(5, 1, 200)]);
    await setAlive(B - 45 * M + 10_000);
    await start();
    await host.flush();
    expect(await alarms()).toHaveLength(1);
    await stop();
    // the interrupted run had stored the whole alarm (with its clear); a later start's window begins inside it
    await setAliveRaw(B - 20 * M + 10_000);
    await start();
    await host.flush();
    const rows = await alarms();
    expect(rows).toHaveLength(1);
    expect(new Date(rows[0].started_at).getTime()).toBe(B - 40 * M);
  });

  it('an alarm open at the stop that clears in the gap and breaches again gives two rows (G3)', async () => {
    // the first alarm began before the stop and is still open in the database; the gap clears it and breaches again
    await store([
      ...span(60, 41, 200),
      ...span(40, 30, 270),
      ...span(29, 20, 200),
      ...span(19, 15, 270),
      ...span(14, 1, 200),
    ]);
    await setAlive(B - 45 * M + 10_000);
    await start();
    await host.flush();
    await stop();
    // as the database was at the stop: the first row open, the second not yet written
    await pg.query(`DELETE FROM app.alarm WHERE started_at > to_timestamp($1 / 1000.0)`, [
      B - 40 * M,
    ]);
    await pg.query(
      `UPDATE app.alarm SET state = 'active', cleared_at = NULL, acknowledged_at = NULL WHERE rule_id = $1`,
      [ruleId],
    );
    await setAliveRaw(B - 35 * M + 10_000);
    await start();
    await host.flush();
    const rows = await alarms();
    expect(rows.map((r) => new Date(r.started_at).getTime())).toEqual([B - 40 * M, B - 19 * M]);
  });

  it('rows whose link to their incident was lost in a kill are linked on the repeat run, once (H1)', async () => {
    await store([...span(60, 41, 200), ...span(40, 30, 270), ...span(29, 1, 200)]);
    await setAlive(B - 45 * M + 10_000);
    await start();
    await host.flush();
    await stop();
    const count = async () =>
      (
        await pg.query(
          `SELECT (SELECT count(*) FROM app.alarm WHERE rule_id = $1)::int AS a,
                  (SELECT count(*) FROM app.alarm WHERE rule_id = $1 AND incident_id IS NOT NULL)::int AS linked,
                  (SELECT count(*) FROM app.incident)::int AS inc`,
          [ruleId],
        )
      ).rows[0];
    const before = await count();
    expect(before.linked).toBe(1);
    // the killed run had written the row and the incident but not the link
    await pg.query(`UPDATE app.alarm SET incident_id = NULL WHERE rule_id = $1`, [ruleId]);
    await pg.query(`UPDATE app.incident SET alarm_count = 0, device_count = 0`);
    await setAliveRaw(B - 45 * M + 10_000);
    await start();
    await host.flush();
    expect(await count()).toEqual(before);
  });

  it('an old window left on record is replayed from nothing: the live row is not closed before it began (review round 7)', async () => {
    await store([...span(299, 31, 200), ...span(30, 1, 270)]);
    await setAlive(B - 45 * M + 10_000);
    await start();
    await host.flush();
    await stop();
    const before = await alarms();
    expect(before).toHaveLength(1);
    expect(before[0].state).toBe('active');
    // an earlier run left the window five hours back on record; live running went on since
    await pg.query(
      `INSERT INTO app.site_setting (site_id, key, value) VALUES ('s1', 'alarm_catchup_pending', $1::jsonb)
       ON CONFLICT (site_id, key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify({ windows: [{ from: B - 300 * M, to: B - 240 * M }] })],
    );
    await setAliveRaw(B - 10 * M + 10_000);
    await start();
    await host.flush();
    const rows = await alarms();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: before[0].id, state: 'active', cleared_at: null });
    expect(new Date(rows[0].started_at).getTime()).toBe(new Date(before[0].started_at).getTime());
  });

  it('a repeat run keeps a row the interrupted run left open: not cleared before its own start, no duplicate (review round 9)', async () => {
    await store([...span(60, 5, 200), ...span(4, 1, 270)]);
    await setAlive(B - 10 * M + 10_000);
    await start();
    await host.flush();
    await stop();
    const before = await alarms();
    expect(before).toHaveLength(1);
    expect(before[0].state).toBe('active');
    // the interrupted run never moved the stop time on: the same window again
    await setAliveRaw(B - 10 * M + 10_000);
    await start();
    await host.flush();
    const rows = await alarms();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: before[0].id, state: 'active', cleared_at: null });
    expect(new Date(rows[0].started_at).getTime()).toBe(B - 4 * M);
  });

  it('a repeat run over a row the interrupted run left open: it clears at its time; a return starts a new row (review round 10)', async () => {
    const T = (m: number) => B - m * M;
    const reopen = (startedMin: number) =>
      pg.query(
        `UPDATE app.alarm SET state = 'active', cleared_at = NULL, acknowledged_at = NULL
          WHERE rule_id = $1 AND started_at = to_timestamp($2 / 1000.0)`,
        [ruleId, T(startedMin)],
      );
    // clears at -2 min
    await store([...span(60, 5, 200), ...span(4, 3, 270), ...span(2, 1, 200)]);
    await setAlive(B - 10 * M + 10_000);
    await start();
    await host.flush();
    await stop();
    const first = await alarms();
    expect(first).toHaveLength(1);
    await reopen(4);
    await setAliveRaw(B - 10 * M + 10_000);
    await start();
    await host.flush();
    await stop();
    let rows = await alarms();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: first[0].id, state: 'cleared' });
    expect(new Date(rows[0].cleared_at).getTime()).toBe(T(2));
    // clears at -2 min and comes back at -1 min
    await reset();
    await store([...span(60, 5, 200), ...span(4, 3, 270), ...span(2, 2, 200), ...span(1, 1, 270)]);
    await setAlive(B - 10 * M + 10_000);
    await start();
    await host.flush();
    await stop();
    const both = await alarms();
    expect(both).toHaveLength(2);
    await pg.query(
      `DELETE FROM app.alarm WHERE rule_id = $1 AND started_at = to_timestamp($2 / 1000.0)`,
      [ruleId, T(1)],
    );
    await reopen(4);
    await setAliveRaw(B - 10 * M + 10_000);
    await start();
    await host.flush();
    rows = await alarms();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => [new Date(r.started_at).getTime(), r.state])).toEqual([
      [T(4), 'cleared'],
      [T(1), 'active'],
    ]);
    expect(rows[0].id).toBe(both[0].id);
    expect(new Date(rows[0].cleared_at).getTime()).toBe(T(2));
  });

  it('respects the 24 hour cap: a breach older than that is not raised, a newer one is', async () => {
    const rows: [number, number][] = [
      ...span(3 * 24 * 60, 50 * 60 + 5, 200),
      ...span(50 * 60 + 4, 50 * 60, 270), // 50 h ago: outside the cap
      ...span(50 * 60 - 1, 5 * 60 + 5, 200),
      ...span(5 * 60 + 4, 5 * 60, 270), // 5 h ago: inside
      ...span(5 * 60 - 1, 1, 200),
    ];
    await store(rows);
    await setAlive(B - 3 * 24 * 60 * M);
    await start();
    // the real clock may have passed a minute since B was taken: the window is exactly 24 h, to a minute mark
    const w = host.lastCatchUp?.window;
    expect(w).toMatchObject({ truncated: true });
    expect(w!.toMs - w!.fromMs).toBe(24 * 60 * M);
    expect(w!.toMs % M).toBe(0);
    expect(w!.toMs - B).toBeLessThanOrEqual(5 * M);
    await host.flush();
    const found = await alarms();
    expect(found).toHaveLength(1);
    expect(new Date(found[0].started_at).getTime()).toBe(B - (5 * 60 + 4) * M);
    expect(found[0].detail.catchUpWindow.truncated).toBe(true);
  });

  it('with no stored history for the gap nothing is raised', async () => {
    await setAlive(B - 30 * M);
    await start();
    expect(host.lastCatchUp).toMatchObject({ raised: 0, cleared: 0, rows: 0 });
    expect(await alarms()).toHaveLength(0);
  });

  it('without a stored sign of life (first start or upgrade) the history is not replayed', async () => {
    await store(span(30, 1, 270));
    await setAlive(null);
    await start();
    expect(host.lastCatchUp).toBeUndefined();
    expect(await alarms()).toHaveLength(0);
  });
});
