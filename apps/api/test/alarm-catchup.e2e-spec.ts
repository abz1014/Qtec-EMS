import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { PgCatchUpHistory } from '../src/alarms/catchup-history';
import { IncidentRepository } from '../src/app-db/alarm.repositories';
import { PgIncidentRepository } from '../src/app-db/pg-alarm.repositories';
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

  it('an alarm still on at the end of an old window is closed there, and a later one is its own record (F-9b)', async () => {
    await store([...span(299, 251, 200), ...span(250, 240, 270), ...span(30, 1, 270)]);
    await setAlive(B - 10 * M);
    await pg.query(
      `INSERT INTO app.site_setting (site_id, key, value) VALUES ('s1', 'alarm_catchup_pending', $1::jsonb)
       ON CONFLICT (site_id, key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify({ windows: [{ from: B - 299 * M, to: B - 240 * M }] })],
    );
    await start();
    await host.flush();
    const rows = await alarms();
    expect(rows.map((r) => [new Date(r.started_at).getTime(), r.state])).toEqual([
      [B - 250 * M, 'cleared'],
      [B - 10 * M, 'active'],
    ]);
    expect(new Date(rows[0].cleared_at).getTime()).toBe(B - 240 * M);
    expect(rows[0].detail.clearReason).toBe('end_not_known');
    expect(rows[1].detail.clearReason).toBeUndefined();
  });

  /** Puts old windows on record, in minutes before B, as an earlier run that did not finish leaves them. */
  const pending = (...windows: [from: number, to: number][]) =>
    pg.query(
      `INSERT INTO app.site_setting (site_id, key, value) VALUES ('s1', 'alarm_catchup_pending', $1::jsonb)
       ON CONFLICT (site_id, key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify({ windows: windows.map(([f, t]) => ({ from: B - f * M, to: B - t * M })) })],
    );
  /** One run that ends with the alarm on since `from` minutes ago (values only in `from`..`to`). */
  const openSince = async (from: number, to: number): Promise<void> => {
    await store(span(from, to, 270));
    await setAlive(B - (from + 10) * M);
    await start();
    await host.flush();
    await stop();
  };
  /** Minutes before B of each row's start and end, its state and who acknowledged it. */
  const history = async () =>
    (
      await pg.query(
        `SELECT state, started_at, cleared_at, acknowledged_by, incident_id, detail
           FROM app.alarm WHERE rule_id = $1 ORDER BY started_at`,
        [ruleId],
      )
    ).rows.map((r: Body) => ({
      from: (B - new Date(r.started_at).getTime()) / M,
      to: r.cleared_at ? (B - new Date(r.cleared_at).getTime()) / M : null,
      state: r.state as string,
      by: r.acknowledged_by as string | null,
      incident: r.incident_id as string | null,
      reason: (r.detail?.clearReason ?? null) as string | null,
    }));
  const row = (from: number, to: number | null, by: string | null = null) => ({
    from,
    to,
    state: to === null ? 'active' : 'cleared',
    by,
  });

  it('an old occurrence of an alarm that is on now is stored as history, once (F-9b, answers 162 and 195)', async () => {
    await openSince(30, 1);
    await store([...span(299, 271, 200), ...span(270, 266, 270), ...span(265, 240, 200)]);
    await setAliveRaw(B - 2 * M);
    for (let run = 0; run < 2; run++) {
      await pending([299, 240]);
      await start();
      await host.flush();
      expect(await history()).toMatchObject([row(270, 265, 'system'), row(30, null)]);
      await stop();
    }
    const [old] = await alarms();
    expect(await transitions(old.id)).toEqual(['pickup', 'dropout', 'ack']);
    const note = await pg.query(`SELECT ack_note FROM app.alarm WHERE id = $1`, [old.id]);
    expect(note.rows[0].ack_note).toBe('superseded by a new pick-up');
    // known as the recheck's own row, so a repeat run after a kill links it to its incident
    expect(old.detail.foundOnCatchUp).toBe(true);
  });

  it('a history record keeps the time of its own worst value (F-9b)', async () => {
    await openSince(30, 1);
    await store([...span(299, 271, 200), ...span(270, 266, 270), ...span(265, 240, 200)]);
    await extremes(268, 270, 290);
    await setAliveRaw(B - 2 * M);
    await pending([299, 240]);
    await start();
    await host.flush();
    const [r] = (
      await pg.query(
        `SELECT extreme_value, extreme_at FROM app.alarm WHERE rule_id = $1 ORDER BY started_at LIMIT 1`,
        [ruleId],
      )
    ).rows as Body[];
    expect([r.extreme_value, (B - new Date(r.extreme_at).getTime()) / M]).toEqual([290, 268]);
  });

  it('an acknowledgement, shelf and peak that came after the return belong to the running record (F-9b)', async () => {
    await openSince(320, 300);
    await pg.query(
      `UPDATE app.alarm SET acknowledged_at = to_timestamp($2 / 1000.0), acknowledged_by = 'eng',
              ack_note = 'seen', extreme_value = 300, peak_value = 300,
              extreme_at = to_timestamp($3 / 1000.0), shelved_until = to_timestamp($4 / 1000.0),
              shelved_by = 'eng', shelve_note = 'noisy'
        WHERE rule_id = $1`,
      [ruleId, B - 100 * M, B - 90 * M, B + 120 * M],
    );
    await store([...span(299, 281, 270), ...span(280, 251, 200), ...span(250, 240, 270)]);
    await setAliveRaw(B - 2 * M);
    await pending([299, 240]);
    await start();
    await host.flush();
    const rows = (
      await pg.query(
        `SELECT acknowledged_by, ack_note, extreme_value, shelved_by, shelve_note
           FROM app.alarm WHERE rule_id = $1 ORDER BY started_at`,
        [ruleId],
      )
    ).rows;
    expect(rows).toEqual([
      expect.objectContaining({ acknowledged_by: 'system', extreme_value: 270 }),
      {
        acknowledged_by: 'eng',
        ack_note: 'seen',
        extreme_value: 300,
        shelved_by: 'eng',
        shelve_note: 'noisy',
      },
    ]);
    expect(
      host.engine.snapshots().find((x) => x.level === 'hi' && x.startedAt === B - 250 * M),
    ).toMatchObject({ state: 'active_acked', extremeValue: 300 });
  });

  it('an alarm the live readings ended while the window was read is not split (F-9b)', async () => {
    await openSince(320, 300);
    await store([...span(299, 281, 270), ...span(280, 251, 200), ...span(250, 240, 270)]);
    await setAliveRaw(B - 2 * M);
    await pending([299, 240]);
    const read = PgCatchUpHistory.prototype.buckets;
    const spy = jest
      .spyOn(PgCatchUpHistory.prototype, 'buckets')
      .mockImplementation(async function (this: PgCatchUpHistory, ...args) {
        if (args[1].getTime() === B - 299 * M)
          app!
            .get(AlarmEngineService)
            .engine.ingest(
              [{ deviceId: 'mtr-10', tagKey: 'v_an', v: 200, q: 0, t: Date.now() }],
              Date.now(),
            );
        return read.apply(this, args);
      });
    try {
      await start();
      await host.flush();
    } finally {
      spy.mockRestore();
    }
    expect(await history()).toMatchObject([row(320, null)]);
  });

  /** Reads of the window that begins `from` minutes before B fail, as with a database that is away. */
  const failWindow = (from: number) => {
    const read = PgCatchUpHistory.prototype.buckets;
    return jest.spyOn(PgCatchUpHistory.prototype, 'buckets').mockImplementation(async function (
      this: PgCatchUpHistory,
      ...args
    ) {
      if (args[1].getTime() === B - from * M) throw new Error('read refused');
      return read.apply(this, args);
    });
  };

  it('a later window does not split an alarm while an older one is still on record (F-9b)', async () => {
    await openSince(700, 690);
    await store([
      ...span(600, 551, 270),
      ...span(550, 541, 200),
      ...span(540, 500, 270),
      ...span(299, 281, 270),
      ...span(280, 251, 200),
      ...span(250, 240, 270),
    ]);
    await setAliveRaw(B - 2 * M);
    await pending([600, 500], [299, 240]);
    const spy = failWindow(600);
    try {
      await start();
      await host.flush();
      expect(await history()).toMatchObject([row(700, null)]);
      await stop();
    } finally {
      spy.mockRestore();
    }
    await start();
    await host.flush();
    expect(await history()).toMatchObject([
      row(700, 550, 'system'),
      row(540, 280, 'system'),
      row(250, null),
    ]);
  }, 60_000);

  it('three times on and off in one old window give three records; one still on at its end is skipped (F-9b)', async () => {
    await openSince(30, 1);
    await store([
      ...span(299, 291, 200),
      ...span(290, 289, 270),
      ...span(288, 281, 200),
      ...span(280, 279, 270),
      ...span(278, 271, 200),
      ...span(270, 269, 270),
      ...span(268, 245, 200),
      ...span(244, 240, 270),
    ]);
    await setAliveRaw(B - 2 * M);
    await pending([299, 240]);
    await start();
    await host.flush();
    expect(await history()).toMatchObject([
      row(290, 288, 'system'),
      row(280, 278, 'system'),
      row(270, 268, 'system'),
      row(30, null),
    ]);
  });

  it('two old outages one after the other: separate records, and a later alarm joins neither (F-9b)', async () => {
    await store([
      ...span(299, 251, 200),
      ...span(250, 240, 270),
      ...span(199, 171, 200),
      ...span(170, 165, 270),
      ...span(164, 140, 200),
      ...span(30, 1, 270),
    ]);
    await setAlive(B - 40 * M);
    await pending([299, 240], [199, 140]);
    await start();
    await host.flush();
    const rows = await history();
    expect(rows).toMatchObject([
      { ...row(250, 240), reason: 'end_not_known' },
      { ...row(170, 164), reason: null },
      row(30, null),
    ]);
    expect(new Set(rows.map((r) => r.incident)).size).toBe(3);
    // end not known, a real end, still on
    expect(await Promise.all(rows.map((r) => incident(r.incident!)))).toEqual([
      { ago: 240, approximate: true },
      { ago: 164, approximate: false },
      { ago: expect.any(Number), approximate: true },
    ]);
  });

  it('an acknowledged alarm that ended and came back in an old window: real times, a new record (F-9b, answer 182)', async () => {
    await openSince(320, 300);
    await pg.query(
      `UPDATE app.alarm SET acknowledged_at = to_timestamp($2 / 1000.0), acknowledged_by = 'eng'
        WHERE rule_id = $1`,
      [ruleId, B - 290 * M],
    );
    await store([...span(299, 281, 270), ...span(280, 251, 200), ...span(250, 240, 270)]);
    await setAliveRaw(B - 2 * M);
    for (let run = 0; run < 2; run++) {
      await pending([299, 240]);
      await start();
      await host.flush();
      expect(await history()).toMatchObject([row(320, 280, 'eng'), row(250, null)]);
      expect(
        host.engine.snapshots().find((s) => s.level === 'hi' && s.startedAt === B - 250 * M),
      ).toMatchObject({ state: 'active_unacked' });
      await stop();
    }
  });

  it('an alarm that ended in an old window and did not come back is left as it was (F-9b, answer 182)', async () => {
    await openSince(320, 300);
    await store([...span(299, 281, 270), ...span(280, 240, 200)]);
    await setAliveRaw(B - 2 * M);
    await pending([299, 240]);
    await start();
    await host.flush();
    expect(await history()).toMatchObject([row(320, null)]);
  });

  /** An incident that was open at the stop, holding the alarm that was on. */
  const openIncident = async (): Promise<string> => {
    const id = '11111111-2222-4333-9444-555555555555';
    await pg.query(
      `INSERT INTO app.incident (id, site_id, signature, category, title, started_at, max_priority,
                                 alarm_count, device_count)
       SELECT $1, site_id, 'f9b', category, 'open at the stop', started_at, priority, 1, 1
         FROM app.alarm WHERE rule_id = $2`,
      [id, ruleId],
    );
    await pg.query(`UPDATE app.alarm SET incident_id = $1 WHERE rule_id = $2`, [id, ruleId]);
    return id;
  };
  const incident = async (id: string) => {
    const [r] = (
      await pg.query(`SELECT ended_at, end_approximate FROM app.incident WHERE id = $1`, [id])
    ).rows as Body[];
    return {
      ago: r.ended_at ? (B - new Date(r.ended_at).getTime()) / M : null,
      approximate: r.end_approximate as boolean,
    };
  };

  it('an incident open at the stop ends when the recheck says its alarm ended (F-9b, answer 196)', async () => {
    await openSince(320, 300);
    const id = await openIncident();
    await store([...span(299, 281, 270), ...span(280, 1, 200)]);
    await setAliveRaw(B - 300 * M);
    await start();
    await host.flush();
    expect(await incident(id)).toEqual({ ago: 280, approximate: false });
    const res = await app!.inject({
      method: 'GET',
      url: '/api/v1/incidents?limit=50',
      headers: { cookie: `${SESSION_COOKIE}=${engineerToken}` },
    });
    expect((JSON.parse(res.body) as Body).items.find((i: Body) => i.id === id)).toMatchObject({
      endedAt: new Date(B - 280 * M).toISOString(),
      endApproximate: false,
    });
  });

  it('an incident is not given a real end from a first normal minute after a hole (F-9b)', async () => {
    await openSince(320, 300);
    const id = await openIncident();
    await store(span(9, 1, 200));
    await setAliveRaw(B - 300 * M);
    await start();
    await host.flush();
    expect((await incident(id)).approximate).toBe(true);
  });

  it('nor from the cut of a window of three days stopped, also with normal readings on both sides (F-9b)', async () => {
    await openSince(320, 300);
    // the alarm is three days old
    await pg.query(`UPDATE app.alarm SET started_at = to_timestamp($1 / 1000.0)`, [B - 4400 * M]);
    const id = await openIncident();
    await pg.query('DELETE FROM sample_1m');
    await store(span(1500, 1, 200));
    await setAliveRaw(B - 3 * 1440 * M);
    await start();
    await host.flush();
    expect((await incident(id)).approximate).toBe(true);
  });

  it.each([
    [
      'ran from -8 to -1',
      () => [...span(8, 2, 270), ...span(1, 1, 200)],
      { ago: 1, approximate: false },
    ],
    ['is still on', () => span(8, 1, 270), { ago: expect.any(Number), approximate: true }],
  ])(
    'the incident of an alarm the recheck found, which %s, says how sure its end is (F-9b)',
    async (_name, rows, expected) => {
      await store([...span(20, 9, 200), ...rows()]);
      await setAlive(B - 10 * M);
      await start();
      await host.flush();
      const [found] = await history();
      expect(await incident(found!.incident!)).toEqual(expected);
    },
  );

  it('an alarm that ended at -241 in an old window gives its incident that end, not the window end (F-9b)', async () => {
    await store([...span(299, 251, 200), ...span(250, 242, 270), ...span(241, 240, 200)]);
    await setAliveRaw(B - 2 * M);
    await pending([299, 240]);
    await start();
    await host.flush();
    const [found] = await history();
    expect(await incident(found!.incident!)).toEqual({ ago: 241, approximate: false });
  });

  it('a hole before the normal minute: no split, and a recheck incident stays approximate (F-9b)', async () => {
    await openSince(320, 300);
    await store([...span(299, 290, 270), ...span(200, 200, 200), ...span(199, 190, 270)]);
    await setAliveRaw(B - 2 * M);
    await pending([299, 180]);
    await start();
    await host.flush();
    expect(await history()).toMatchObject([row(320, null)]);
    await reset();
    // an alarm the recheck itself found, then a hole, then normal: its incident is closed by the replay's quiet time
    await store([...span(299, 251, 200), ...span(250, 245, 270), ...span(200, 140, 200)]);
    await setAliveRaw(B - 2 * M);
    await pending([299, 140]);
    await start();
    await host.flush();
    const [found] = await history();
    expect((await incident(found!.incident!)).approximate).toBe(true);
  });

  it('a correction that fails is tried again, and never replaces a real end (F-9b)', async () => {
    await openSince(320, 300);
    const id = await openIncident();
    await setAlive(null);
    await start();
    await host.flush();
    await stop();
    await store([...span(299, 281, 270), ...span(280, 240, 200)]);
    await setAliveRaw(B - 2 * M);
    await pending([299, 240]);
    const spy = jest
      .spyOn(PgIncidentRepository.prototype, 'correctEnd')
      .mockRejectedValue(new Error('refused'));
    try {
      await start();
      await host.flush();
      expect((await incident(id)).approximate).toBe(true);
      await stop();
    } finally {
      spy.mockRestore();
    }
    await start();
    await host.flush();
    expect(await incident(id)).toEqual({ ago: 280, approximate: false });
    await app!.get(IncidentRepository).correctEnd!(id, new Date(B));
    expect(await incident(id)).toEqual({ ago: 280, approximate: false });
  });

  it('an end is not corrected while an older window is still on record (F-9b)', async () => {
    await openSince(700, 690);
    const id = await openIncident();
    await setAlive(null);
    await start();
    await host.flush();
    await stop();
    await store([...span(600, 500, 270), ...span(299, 281, 270), ...span(280, 240, 200)]);
    await setAliveRaw(B - 2 * M);
    await pending([600, 500], [299, 240]);
    const spy = failWindow(600);
    try {
      await start();
      await host.flush();
      expect((await incident(id)).approximate).toBe(true);
    } finally {
      spy.mockRestore();
    }
  }, 60_000);

  it('an end marked approximate is replaced by a later recheck, and only by a real end (F-9b, answer 201)', async () => {
    await openSince(320, 300);
    const id = await openIncident();
    // no sign of life: nothing is rechecked, so the incident ends at this restart, marked
    await setAlive(null);
    await start();
    await host.flush();
    const first = await incident(id);
    expect(first.approximate).toBe(true);
    expect(first.ago!).toBeLessThan(1);
    await stop();
    // a recheck in which the alarm stays on changes nothing
    await store(span(299, 281, 270));
    await setAliveRaw(B - 2 * M);
    await pending([299, 281]);
    await start();
    await host.flush();
    expect(await incident(id)).toEqual(first);
    await stop();
    // one that shows the end replaces it
    await store(span(280, 240, 200));
    await setAliveRaw(B - 2 * M);
    await pending([299, 240]);
    await start();
    await host.flush();
    expect(await incident(id)).toEqual({ ago: 280, approximate: false });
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

  /** A start with the window that begins `from` minutes before B unreadable, then one that reads it. */
  const twoStarts = async (from: number, between: () => Promise<void>): Promise<void> => {
    const spy = failWindow(from);
    try {
      await start();
      await host.flush();
      await between();
      await stop();
    } finally {
      spy.mockRestore();
    }
    await start();
    await host.flush();
  };

  it('a first normal minute after a hole stays approximate at the next start too (F-9b)', async () => {
    await openSince(320, 300);
    const id = await openIncident();
    await store([...span(299, 31, 270), ...span(9, 1, 200)]);
    await setAliveRaw(B - 40 * M);
    await pending([299, 240]);
    await twoStarts(299, async () => expect((await incident(id)).approximate).toBe(true));
    expect((await incident(id)).approximate).toBe(true);
  }, 60_000);

  it('the cut of a 24 hour window stays approximate at the next start too (F-9b)', async () => {
    await openSince(320, 300);
    await pg.query(`UPDATE app.alarm SET started_at = to_timestamp($1 / 1000.0)`, [B - 4700 * M]);
    const id = await openIncident();
    await pg.query('DELETE FROM sample_1m');
    await store(span(1500, 1, 200));
    await setAliveRaw(B - 3 * 1440 * M);
    await pending([4600, 4500]);
    await twoStarts(4600, async () => expect((await incident(id)).approximate).toBe(true));
    expect((await incident(id)).approximate).toBe(true);
  }, 60_000);

  it('an end a later window proved is not lost while an older one is still on record (F-9b)', async () => {
    await openSince(700, 690);
    const id = await openIncident();
    await store([...span(600, 500, 270), ...span(299, 191, 270), ...span(190, 150, 200)]);
    await setAliveRaw(B - 2 * M);
    await pending([600, 500], [299, 150]);
    await twoStarts(600, async () => expect((await incident(id)).approximate).toBe(true));
    expect(await incident(id)).toEqual({ ago: 190, approximate: false });
  }, 60_000);

  /** An alarm on before the window, acknowledged `ackAgo` minutes before B, then the window's readings. */
  const splitAcked = async (ackAgo: number, rows: [number, number][]): Promise<void> => {
    await openSince(320, 300);
    await pg.query(
      `UPDATE app.alarm SET acknowledged_at = to_timestamp($1 / 1000.0), acknowledged_by = 'eng'`,
      [B - ackAgo * M],
    );
    await store(rows);
    await setAliveRaw(B - 2 * M);
    await pending([299, 240]);
    await start();
    await host.flush();
  };

  it('with two returns in one outage an earlier acknowledgement does not reach the running record (F-9b)', async () => {
    await splitAcked(265, [
      ...span(299, 281, 270),
      ...span(280, 271, 200),
      ...span(270, 260, 270),
      ...span(259, 251, 200),
      ...span(250, 240, 270),
    ]);
    expect(await history()).toMatchObject([
      row(320, 280, 'eng'),
      row(270, 259, 'system'),
      row(250, null),
    ]);
  });

  it('an acknowledgement given exactly at the return belongs to the running record (F-9b)', async () => {
    await splitAcked(250, [...span(299, 281, 270), ...span(280, 251, 200), ...span(250, 240, 270)]);
    expect(await history()).toMatchObject([row(320, 280, 'system'), row(250, null, 'eng')]);
    expect(
      host.engine.snapshots().find((x) => x.level === 'hi' && x.startedAt === B - 250 * M),
    ).toMatchObject({ state: 'active_acked' });
  });

  /** The windows on record, in minutes before B. */
  const onRecord = async (): Promise<[number, number][]> => {
    const r = await pg.query(
      `SELECT value FROM app.site_setting WHERE site_id = 's1' AND key = 'alarm_catchup_pending'`,
    );
    return (r.rows[0]?.value.windows ?? []).map((w: Body) => [(B - w.from) / M, (B - w.to) / M]);
  };

  it('windows do not pile up on record behind one that never succeeds (F-9b)', async () => {
    await openSince(700, 690);
    const id = await openIncident();
    await store([...span(299, 191, 270), ...span(190, 150, 200)]);
    await setAliveRaw(B - 2 * M);
    await pending([600, 500], [299, 150]);
    const spy = failWindow(600);
    try {
      for (let restart = 0; restart < 5; restart++) {
        await start();
        await host.flush();
        // the window that cannot be read, and the one that holds the proven end: nothing else
        expect(await onRecord()).toEqual([
          [600, 500],
          [299, 150],
        ]);
        await stop();
        await setAliveRaw(B - 2 * M);
      }
    } finally {
      spy.mockRestore();
    }
    await start();
    await host.flush();
    expect(await incident(id)).toEqual({ ago: 190, approximate: false });
    expect(await onRecord()).toEqual([]);
  }, 90_000);

  it('an alarm the stored minutes already show as ended before the stop gets no exact end (F-9b)', async () => {
    await openSince(320, 300);
    const id = await openIncident();
    // normal from -280, but the live readings were missing: the alarm was still open at the stop at -30
    await store([...span(299, 281, 270), ...span(280, 1, 200)]);
    await setAliveRaw(B - 30 * M);
    await start();
    await host.flush();
    expect((await incident(id)).approximate).toBe(true);
  });

  it('nor does the recorded history give one to such an alarm in a later window (F-9b)', async () => {
    await openSince(320, 300);
    const id = await openIncident();
    await setAlive(null);
    await start();
    await host.flush();
    await stop();
    await store([...span(299, 281, 270), ...span(280, 100, 200)]);
    await setAliveRaw(B - 2 * M);
    await pending([200, 100]);
    await start();
    await host.flush();
    expect((await incident(id)).approximate).toBe(true);
  });

  it('an end marked as not seen is corrected once an older window proves it (F-9b, answer 201)', async () => {
    await openSince(320, 300);
    const id = await openIncident();
    await store([...span(299, 261, 270), ...span(260, 240, 200), ...span(9, 1, 200)]);
    await setAliveRaw(B - 40 * M);
    await pending([299, 240]);
    await twoStarts(299, async () => expect((await incident(id)).approximate).toBe(true));
    expect(await incident(id)).toEqual({ ago: 260, approximate: false });
    const [r] = await alarms();
    expect(r.detail.endNotSeen).toBe(false);
  }, 60_000);

  it('a warning raised to alarm level is not the end of the condition (F-9b, answer 201)', async () => {
    // the built-in voltage rule: one value is one alarm, the warning gives way to the alarm
    const first = ruleId;
    try {
      // 248 V: over its warning limit, under its alarm limit (and under the 250 V of this file's rule)
      await store(span(320, 300, 248));
      await setAlive(B - 330 * M);
      await start();
      await host.flush();
      await stop();
      const found = await pg.query(
        `SELECT rule_id FROM app.alarm WHERE level = 'hi' AND detail->>'ruleName' LIKE 'Phase voltage%'`,
      );
      expect(found.rows).toHaveLength(1);
      ruleId = found.rows[0].rule_id;
      expect(await history()).toMatchObject([row(320, null)]);
      const id = await openIncident();
      await setAlive(null);
      await start();
      await host.flush();
      await stop();
      await store([...span(299, 281, 248), ...span(280, 270, 270), ...span(269, 240, 230)]);
      await setAliveRaw(B - 2 * M);
      await pending([299, 240]);
      await start();
      await host.flush();
      expect((await incident(id)).approximate).toBe(true);
    } finally {
      ruleId = first;
    }
  });

  /** Incidents that no alarm belongs to. */
  const emptyIncidents = async (): Promise<string[]> =>
    (
      await pg.query(
        `SELECT title FROM app.incident i
          WHERE NOT EXISTS (SELECT 1 FROM app.alarm a WHERE a.incident_id = i.id)`,
      )
    ).rows.map((r: Body) => r.title as string);

  it('a return that ended again beside an alarm that is on now writes no empty incident (F-9b)', async () => {
    await openSince(320, 300);
    await store([
      ...span(299, 291, 270),
      ...span(290, 281, 200),
      ...span(280, 270, 270),
      ...span(269, 240, 200),
    ]);
    await setAliveRaw(B - 2 * M);
    await pending([299, 240]);
    await start();
    await host.flush();
    expect(await history()).toMatchObject([row(320, null)]);
    expect(await emptyIncidents()).toEqual([]);
  });

  it('a second rule that joins an alarm whose record is left alone has its incident (F-9b)', async () => {
    const cookie = `${SESSION_COOKIE}=${engineerToken}`;
    const headers = { [CSRF_HEADER]: CSRF_VALUE, cookie };
    await store(span(320, 300, 255));
    await setAlive(B - 330 * M);
    await start();
    await host.flush();
    const res = await app!.inject({
      method: 'POST',
      url: '/api/v1/alarms/rules',
      headers,
      payload: {
        type: 'threshold',
        siteId: 's1',
        name: 'Very high L1 voltage',
        priority: 'high',
        tagKey: 'v_an',
        levels: { hi: { setpoint: 265, priority: 'high' } },
        scope: { kind: 'devices', ids: ['mtr-10'] },
        delayOnS: 0,
        delayOffS: 0,
      },
    });
    expect(res.statusCode).toBe(201);
    const second = (JSON.parse(res.body) as Body).id as string;
    try {
      await stop();
      // the alarms that are on now end, come back (their records stay as they are), and the second rule joins
      await store([...span(299, 281, 200), ...span(280, 270, 270), ...span(269, 240, 200)]);
      await setAliveRaw(B - 2 * M);
      await pending([299, 240]);
      await start();
      await host.flush();
      const stored = (
        await pg.query(`SELECT incident_id FROM app.alarm WHERE rule_id = $1`, [second])
      ).rows as Body[];
      expect(stored).toHaveLength(1);
      expect(stored[0]!.incident_id).not.toBeNull();
      expect(await emptyIncidents()).toEqual([]);
    } finally {
      if (!app) await start();
      await app!.inject({ method: 'DELETE', url: `/api/v1/alarms/rules/${second}`, headers });
    }
  });

  /** Raises this file's limit to `setpoint` V, as an engineer would while the service runs. */
  const setLimit = async (setpoint: number): Promise<void> => {
    const res = await app!.inject({
      method: 'PUT',
      url: `/api/v1/alarms/rules/${ruleId}`,
      headers: { [CSRF_HEADER]: CSRF_VALUE, cookie: `${SESSION_COOKIE}=${engineerToken}` },
      payload: {
        type: 'threshold',
        siteId: 's1',
        name: 'High L1 voltage',
        priority: 'high',
        tagKey: 'v_an',
        levels: { hi: { setpoint, priority: 'high' } },
        scope: { kind: 'devices', ids: ['mtr-10'] },
        delayOnS: 0,
        delayOffS: 0,
      },
    });
    expect(res.statusCode).toBe(200);
  };

  it('a limit changed between two starts gives no exact end from the old window (F-9b)', async () => {
    await openSince(320, 300);
    const id = await openIncident();
    await store([...span(299, 271, 270), ...span(270, 240, 255)]);
    await setAliveRaw(B - 2 * M);
    await pending([299, 240]);
    try {
      await twoStarts(299, () => setLimit(260));
      expect((await incident(id)).approximate).toBe(true);
    } finally {
      await setLimit(250);
    }
  }, 60_000);

  it('nor does it split an alarm that was raised under the old limit (F-9b, answer 182)', async () => {
    await openSince(320, 300);
    await start();
    try {
      await setLimit(260);
      await host.flush();
      await stop();
      await store([...span(299, 271, 270), ...span(270, 261, 255), ...span(260, 240, 270)]);
      await setAliveRaw(B - 2 * M);
      await pending([299, 240]);
      await start();
      await host.flush();
      expect(await history()).toMatchObject([row(320, null)]);
    } finally {
      if (!app) await start();
      await setLimit(250);
    }
  });

  it.each([
    [200, true],
    [31, false],
  ])(
    'a warning raised at -%i while the live feed was down, stop at -30: end approximate %s (F-9b)',
    async (raisedAt, approximate) => {
      const first = ruleId;
      try {
        await store(span(320, 300, 248));
        await setAlive(B - 330 * M);
        await start();
        await host.flush();
        await stop();
        const found = await pg.query(
          `SELECT rule_id FROM app.alarm WHERE level = 'hi' AND detail->>'ruleName' LIKE 'Phase voltage%'`,
        );
        ruleId = found.rows[0].rule_id;
        const id = await openIncident();
        // the stored minutes have the raise; the live engine never saw it
        await store([...span(299, raisedAt + 1, 248), ...span(raisedAt, 1, 270)]);
        await setAliveRaw(B - 30 * M);
        await start();
        await host.flush();
        expect((await incident(id)).approximate).toBe(approximate);
      } finally {
        ruleId = first;
      }
    },
  );
});
