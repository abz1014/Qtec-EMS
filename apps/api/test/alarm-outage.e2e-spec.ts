import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { AlarmEngineService, HEARTBEAT_KEY } from '../src/alarms/alarm-engine.service';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';
import { LineProxy, lineProxy } from './tcp-proxy';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const SEC = 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The same numbers on every run, so two runs see the same readings (mulberry32). */
const random = (seed: number) => () => {
  let t = (seed += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const RULES = 8;
const STEPS = 160;

/**
 * F-9: nothing the engine stores while the server runs is lost because the database was away. The whole API talks to
 * a real database through a line the test cuts; what is stored afterwards is compared with a run that had no outage.
 */
describe('alarm writes while the database is away (e2e)', () => {
  let fixture: Fixture;
  let line: LineProxy;
  let pg: Client;
  let app: NestFastifyApplication | undefined;
  let host: AlarmEngineService;
  const ruleIds: string[] = [];
  /** The engine's clock: moved by the test, so two runs can be compared to the millisecond. */
  let t0 = 0;
  let now = 0;

  const start = async (): Promise<void> => {
    app = await createApp({
      databaseUrl: line.dsn,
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

  /** A new engine on an empty alarm list, its clock an hour ahead so the start notice is over. */
  const fresh = async (): Promise<void> => {
    line.set('up');
    await stop();
    await pg.query('TRUNCATE app.alarm CASCADE');
    await pg.query('DELETE FROM app.incident');
    await pg.query('DELETE FROM app.site_setting WHERE key = $1', [HEARTBEAT_KEY]);
    await start();
    t0 = Math.floor(Date.now() / 60_000) * 60_000 + 3600_000;
    now = t0;
    host.now = () => now;
    host.retryBaseMs = 2;
    (host as Any).retryMaxMs = 20;
    await host.tick(now);
    await host.flush();
  };

  const value = async (v: number): Promise<void> => {
    (host as Any).onValue('mtr-10', 'v_an', { v, q: 0, t: new Date(now).toISOString() });
    await host.tick(now);
  };

  /** The write takes effect and the answer is lost on the way back. */
  const loseAnswers = (rand: () => number, share: number) => {
    const lost = { count: 0 };
    const wrap = (target: Any, names: string[]) => {
      for (const name of names) {
        const real = target[name].bind(target);
        jest.spyOn(target, name).mockImplementation((async (...args: unknown[]) => {
          const result = await real(...args);
          if (rand() < share) {
            lost.count += 1;
            throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
          }
          return result;
        }) as never);
      }
    };
    wrap((host as Any).instances, [
      'pickup',
      'dropout',
      'ack',
      'shelve',
      'unshelve',
      'recordExtreme',
      'setSuppressed',
      'setChattering',
    ]);
    wrap((host as Any).incidents, ['create', 'attach', 'close']);
    return lost;
  };

  /** Everything stored for the test's own rules, with times measured from the run's start. */
  const stored = async () => {
    const at = (d: Date | null) => (d === null ? null : d.getTime() - t0);
    const alarms = (
      await pg.query(
        `SELECT a.id, r.name, a.level, a.state, a.started_at, a.cleared_at, a.extreme_value, a.acknowledged_at,
                a.shelved_until, a.incident_id
           FROM app.alarm a JOIN app.alarm_rule r ON r.id = a.rule_id
          WHERE a.rule_id = ANY($1::uuid[]) ORDER BY r.name, a.started_at`,
        [ruleIds],
      )
    ).rows as Any[];
    const history = (
      await pg.query(
        `SELECT r.name, t.kind, t.time, t.value FROM app.alarm_transition t
           JOIN app.alarm a ON a.id = t.alarm_id JOIN app.alarm_rule r ON r.id = a.rule_id
          WHERE a.rule_id = ANY($1::uuid[]) ORDER BY r.name, t.time, t.kind, t.value`,
        [ruleIds],
      )
    ).rows as Any[];
    const incidents = (
      await pg.query(
        `SELECT i.started_at, i.ended_at, i.alarm_count FROM app.incident i
          WHERE EXISTS (SELECT 1 FROM app.alarm a WHERE a.incident_id = i.id AND a.rule_id = ANY($1::uuid[]))
          ORDER BY i.started_at, i.alarm_count`,
        [ruleIds],
      )
    ).rows as Any[];
    return {
      alarms: alarms.map((a) => ({
        rule: a.name,
        level: a.level,
        state: a.state,
        started: at(a.started_at),
        cleared: at(a.cleared_at),
        extreme: a.extreme_value,
        acked: at(a.acknowledged_at),
        shelved: at(a.shelved_until),
        inIncident: a.incident_id !== null,
      })),
      history: history.map((h) => ({ rule: h.name, kind: h.kind, at: at(h.time), value: h.value })),
      incidents: incidents.map((i) => ({
        started: at(i.started_at),
        ended: at(i.ended_at),
        alarms: i.alarm_count,
      })),
    };
  };

  /**
   * A random walk over the eight setpoints, with a shelve now and then. `outage` says for each step whether the
   * database is there; without it the run is the one to compare with.
   */
  const run = async (outage?: (step: number) => boolean, lose = 0) => {
    await fresh();
    const lost = lose > 0 ? loseAnswers(random(99), lose) : undefined;
    const rand = random(7);
    let v = 200;
    for (let step = 0; step < STEPS; step++) {
      if (outage) line.set(outage(step) ? 'cut' : 'up');
      now += 5 * SEC;
      v = Math.min(300, Math.max(195, v + Math.round((rand() - 0.5) * 60)));
      await value(v);
      if (step % 23 === 11) {
        const on = host.engine
          .snapshots()
          .find((s) => s.level === 'hi' && s.state === 'active_unacked' && s.shelvedUntil === null);
        const id = on ? (host as Any).meta.get(on.key)?.id : undefined;
        if (id) await host.applyShelve(id, { by: 'eng', actorId: null }, 30, 'known');
      }
      if (outage) await sleep(5);
      else await host.flush();
    }
    now += 3600 * SEC;
    await value(195);
    line.set('up');
    await host.flush(60_000);
    expect(host.queued()).toBe(0);
    expect(host.deadLettered()).toBe(0);
    jest.restoreAllMocks();
    return { ...(await stored()), lost: lost?.count ?? 0 };
  };

  beforeAll(async () => {
    fixture = await createFixture(adminDsn as string);
    line = await lineProxy(fixture.dsn);
    pg = new Client({ connectionString: fixture.dsn });
    await pg.connect();
    await pg.query(
      `INSERT INTO tag (device_id, key, unit, is_counter, meta) VALUES ('mtr-10', 'v_an', 'V', false, '{}')`,
    );
    await start();
    const user = await app!.get(UserRepository).create({
      username: 'eng',
      displayName: 'eng',
      role: 'engineer',
      passwordHash: '!',
    });
    const token = randomBytes(32).toString('base64url');
    await app!.get(SessionRepository).create({
      tokenHash: hashToken(token),
      userId: user.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      ip: null,
      userAgent: null,
    });
    for (let i = 0; i < RULES; i++) {
      const res = await app!.inject({
        method: 'POST',
        url: '/api/v1/alarms/rules',
        headers: { [CSRF_HEADER]: CSRF_VALUE, cookie: `${SESSION_COOKIE}=${token}` },
        payload: {
          type: 'threshold',
          siteId: 's1',
          name: `Over ${210 + i * 10} V`,
          priority: 'high',
          tagKey: 'v_an',
          levels: { hi: { setpoint: 210 + i * 10, priority: 'high' } },
          scope: { kind: 'devices', ids: ['mtr-10'] },
          delayOnS: 0,
          delayOffS: 0,
        },
      });
      expect(res.statusCode).toBe(201);
      ruleIds.push((JSON.parse(res.body) as Any).id);
    }
  });

  afterAll(async () => {
    line?.set('up');
    await stop();
    await line?.close();
    await pg?.end();
    await fixture?.drop();
  });

  let reference: Awaited<ReturnType<typeof run>>;

  it('without an outage: many alarms, ends, shelves and incidents to compare with', async () => {
    reference = await run();
    expect(reference.alarms.length).toBeGreaterThan(40);
    expect(reference.history.filter((h) => h.kind === 'shelve').length).toBeGreaterThan(0);
    expect(reference.incidents.length).toBeGreaterThan(0);
  });

  it('away for the whole run: the same alarms, times, history and incidents afterwards', async () => {
    const got = await run((step) => step >= 2);
    expect({ ...got, lost: 0 }).toEqual(reference);
  });

  it('coming and going at random, with answers lost after the write: the same again', async () => {
    const rand = random(1234);
    let down = false;
    const got = await run(() => (rand() < 0.2 ? (down = !down) : down), 0.15);
    expect(got.lost).toBeGreaterThan(20);
    expect({ ...got, lost: 0 }).toEqual(reference);
  });

  it('ten real seconds without the database at the normal pauses: stored when it is back', async () => {
    await fresh();
    host.retryBaseMs = 1000;
    (host as Any).retryMaxMs = 30_000;
    line.set('cut');
    await value(215);
    await sleep(10_000);
    expect((await stored()).alarms).toEqual([]);
    line.set('up');
    await host.flush(40_000);
    expect((await stored()).alarms).toMatchObject([{ started: 0, state: 'active' }]);
  });

  it('after a full queue the next start brings the lost alarms back and stores none twice', async () => {
    const M = 60 * SEC;
    await fresh();
    await pg.query('DELETE FROM sample_1m');
    const tag = (await pg.query(`SELECT id FROM tag WHERE device_id = 'mtr-10' AND key = 'v_an'`))
      .rows[0].id;
    // the last hour, one reading a minute at second 35; the stored minutes hold the same
    const B = Math.floor(Date.now() / M) * M;
    const from = B - 40 * M;
    let minute = 0;
    const minutes = async (v: number, n: number) => {
      for (let i = 0; i < n; i++, minute++) {
        const bucket = from + minute * M;
        await pg.query(
          `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
           VALUES (to_timestamp($1::bigint / 1000.0), $2, $3, $3, $3, 30, 30, 0)`,
          [bucket, tag, v],
        );
        now = bucket + 35 * SEC;
        await value(v);
      }
    };
    const alive = async () =>
      (await pg.query('SELECT value FROM app.site_setting WHERE key = $1', [HEARTBEAT_KEY])).rows[0]
        .value.v as number;
    await pg.query(`UPDATE app.site_setting SET value = $2::jsonb WHERE key = $1`, [
      HEARTBEAT_KEY,
      JSON.stringify({ v: from - M }),
    ]);

    // stored before anything is lost
    await minutes(200, 2);
    await minutes(215, 2);
    await minutes(200, 2);
    await host.flush();
    line.set('cut');
    Object.assign(host.limits, { hardCap: 4 });
    for (let i = 0; i < 4; i++) {
      await minutes(225, 2);
      await minutes(200, 2);
    }
    line.set('up');
    await host.flush(60_000);
    expect(host.droppedWrites()).toBeGreaterThan(0);
    Object.assign(host.limits, { hardCap: 100_000 });
    // stored after the database is back, and one that is still on at the restart
    await minutes(215, 2);
    await minutes(200, 2);
    await minutes(215, 40 - minute);
    await host.flush();

    /** What the stored minutes hold, per rule: the minute each alarm began. */
    const truth = (setpoint: number) => {
      const starts: number[] = [];
      const values = [200, 200, 215, 215, 200, 200];
      for (let i = 0; i < 4; i++) values.push(225, 225, 200, 200);
      values.push(215, 215, 200, 200);
      while (values.length < 40) values.push(215);
      values.forEach((v, i) => {
        if (v > setpoint && !((values[i - 1] ?? 0) > setpoint)) starts.push(from + i * M);
      });
      return starts;
    };
    const begun = async (setpoint: number) =>
      (
        await pg.query(`SELECT started_at FROM app.alarm WHERE rule_id = $1 ORDER BY started_at`, [
          ruleIds[(setpoint - 210) / 10],
        ])
      ).rows.map((r: Any) => Math.floor(r.started_at.getTime() / M) * M);

    expect((await begun(210)).length).toBeLessThan(truth(210).length);
    expect(await alive()).toBe(from - M);
    await host.writeHeartbeat(now);
    // now the lost time is on record, and the sign of life goes on after it
    expect(
      (await pg.query(`SELECT value FROM app.site_setting WHERE key = 'alarm_catchup_pending'`))
        .rows[0].value.windows,
    ).toEqual([expect.objectContaining({ from: from - M })]);
    await stop();

    await start();
    await host.flush(60_000);
    const setpoints = ruleIds.map((_, i) => 210 + i * 10);
    for (const s of setpoints) expect(await begun(s)).toEqual(truth(s));
    // no rule, the built-in limits included, has two rows that began in the same minute
    const doubled = async () =>
      (
        await pg.query(
          `SELECT rule_id, level, date_trunc('minute', started_at) AS began FROM app.alarm
            WHERE kind <> 'system' AND rule_id IS NOT NULL
            GROUP BY 1, 2, 3 HAVING count(*) > 1`,
        )
      ).rows;
    expect(await doubled()).toEqual([]);
    // and it ends by itself: the restarted service writes its sign of life again
    expect(await alive()).toBeGreaterThan(from);
    await stop();
    await start();
    await host.flush();
    expect(await begun(210)).toEqual(truth(210));
  });

  /**
   * A database that is slow, not away: the sign of life is stored while alarm records still wait, then the service
   * is killed. `breach` is the over-limit time, in seconds from a whole minute; the delay is the rule's own.
   */
  it.each([
    ['of some minutes', 0, 35, 250],
    ['inside one minute', 0, 10, 50],
    ['with a 2 min delay, little longer than it', 120, 35, 250],
    ['with a 2 min delay, over soon after it raised', 120, 35, 195],
  ])(
    'killed while a record %s waits: the next start finds that alarm',
    async (_name, delayS, begin, end) => {
      const M = 60 * SEC;
      await fresh();
      await pg.query('DELETE FROM sample_1m');
      await pg.query(
        `UPDATE app.alarm_rule SET doc = jsonb_set(doc, '{delayOnS}', to_jsonb($2::int)), raise_delay_s = $2
          WHERE id = $1`,
        [ruleIds[0], delayS],
      );
      await host.requestRebuild();
      const tag = (await pg.query(`SELECT id FROM tag WHERE device_id = 'mtr-10' AND key = 'v_an'`))
        .rows[0].id;
      const from = Math.floor(Date.now() / M) * M - 30 * M;
      jest
        .spyOn((host as Any).instances, 'pickup')
        .mockImplementation(() => new Promise(() => undefined));
      for (let s = 0; s < 15 * 60; s += 5) {
        const v = s >= begin && s < end ? 215 : 200;
        now = from + s * SEC;
        await value(v);
        if (s % 15 === 0 && s < end + 60) await host.writeHeartbeat(now);
        if (s % 60 === 55) {
          const bucket = from + s * SEC - 55 * SEC;
          const [lo, hi] = [0, 11].map((_, i) =>
            bucket - from + 60 * SEC > begin * SEC && bucket - from < end * SEC
              ? i === 0
                ? bucket - from >= begin * SEC && bucket - from + 60 * SEC <= end * SEC
                  ? 215
                  : 200
                : 215
              : 200,
          );
          await pg.query(
            `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
             VALUES (to_timestamp($1::bigint / 1000.0), $2, $3, $3, $4, 12, 12, 0)`,
            [bucket, tag, lo, hi],
          );
        }
      }
      await stop();
      jest.restoreAllMocks();
      await start();
      await host.flush(60_000);
      const rows = (
        await pg.query('SELECT started_at FROM app.alarm WHERE rule_id = $1', [ruleIds[0]])
      ).rows as Any[];
      expect(rows).toHaveLength(1);
      expect(Math.abs(rows[0].started_at.getTime() - (from + (begin + delayS) * SEC))).toBeLessThan(
        2 * M,
      );
      await pg.query(
        `UPDATE app.alarm_rule SET doc = jsonb_set(doc, '{delayOnS}', '0'), raise_delay_s = 0 WHERE id = $1`,
        [ruleIds[0]],
      );
    },
  );

  it('a replay that meets the id of a stored row keeps that row and stores the rest', async () => {
    const M = 60 * SEC;
    await fresh();
    await pg.query('DELETE FROM sample_1m');
    const tag = (await pg.query(`SELECT id FROM tag WHERE device_id = 'mtr-10' AND key = 'v_an'`))
      .rows[0].id;
    const from = Math.floor(Date.now() / M) * M - 30 * M;
    // over the limit in minutes 3-4 and 10-11; the live engine only ever saw the second time
    for (let m = 0; m < 20; m++) {
      const v = (m >= 3 && m < 5) || (m >= 10 && m < 12) ? 215 : 200;
      await pg.query(
        `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
         VALUES (to_timestamp($1::bigint / 1000.0), $2, $3, $3, $3, 12, 12, 0)`,
        [from + m * M, tag, v],
      );
    }
    for (const [minute, v] of [
      [10, 215],
      [12, 200],
    ] as const) {
      now = from + minute * M + 35 * SEC;
      await value(v);
    }
    await host.flush();
    const rows = async () =>
      (
        await pg.query(
          `SELECT id, started_at, cleared_at, state, last_value FROM app.alarm
            WHERE rule_id = $1 ORDER BY started_at`,
          [ruleIds[0]],
        )
      ).rows as Any[];
    const [live] = await rows();
    await stop();
    // as after a kill: the sign of life is from before both
    await pg.query(`UPDATE app.site_setting SET value = $2::jsonb WHERE key = $1`, [
      HEARTBEAT_KEY,
      JSON.stringify({ v: from }),
    ]);
    const began = Date.now();
    await start();
    expect(Date.now() - began).toBeLessThan(20_000);
    expect(host.lastCatchUp).toBeDefined();
    const after = await rows();
    expect(after.map((r) => Math.floor((r.started_at.getTime() - from) / M))).toEqual([3, 10]);
    expect(after[1]).toEqual(live);
    expect(after[0].state).toBe('cleared');
    const pending = await pg.query(
      `SELECT value FROM app.site_setting WHERE key = 'alarm_catchup_pending'`,
    );
    expect(pending.rows[0]?.value.windows ?? []).toEqual([]);

    // the same question to the store itself: the id of the cleared row, in its own minute and in another
    const repo = (host as Any).instances;
    const stored = await repo.get(live.id);
    const again = { ...stored, id: live.id, at: new Date(stored.startedAt.getTime() + 1000) };
    again.value = stored.lastValue;
    again.setpoint = 210;
    expect(await repo.pickup(again)).toMatchObject({ kind: 'existing', alarm: { id: live.id } });
    expect(await rows()).toEqual(after);
    const other = await repo.pickup({ ...again, at: new Date(from + 15 * M) });
    expect(other.kind).toBe('opened');
    expect(other.alarm.id).not.toBe(live.id);
    expect((await rows())[1]).toEqual(live);
  });

  /**
   * Rows the live engine stored, replayed over (the sign of life is put back before them). `over` are the times above
   * the limit, in seconds from a whole minute; the live engine sees the readings from `seen` to `killed`.
   */
  it.each([
    ['60 s delay', 60, [[300, 600]], 0, 900, [300]],
    ['120 s delay', 120, [[300, 600]], 0, 900, [300]],
    ['90 s delay from second 45', 90, [[345, 645]], 0, 900, [345]],
    ['30 s delay from second 45', 30, [[345, 645]], 0, 900, [345]],
    ['60 s delay, still on at the kill', 60, [[300, 1800]], 0, 600, [300]],
    [
      '60 s delay, the first of two never stored',
      60,
      [
        [180, 300],
        [480, 720],
      ],
      420,
      900,
      [180, 480],
    ],
    [
      '120 s delay, the first of two never stored',
      120,
      [
        [120, 300],
        [480, 720],
      ],
      420,
      900,
      [120, 480],
    ],
  ] as const)(
    'a replay over stored rows adds no second one: %s',
    async (_name, delayS, over, seen, killed, began) => {
      const M = 60 * SEC;
      await fresh();
      await pg.query('DELETE FROM sample_1m');
      const delay = (s: number) =>
        pg.query(
          `UPDATE app.alarm_rule SET doc = jsonb_set(doc, '{delayOnS}', to_jsonb($2::int)), raise_delay_s = $2
            WHERE id = $1`,
          [ruleIds[0], s],
        );
      await delay(delayS);
      await host.requestRebuild();
      const tag = (await pg.query(`SELECT id FROM tag WHERE device_id = 'mtr-10' AND key = 'v_an'`))
        .rows[0].id;
      const from = Math.floor(Date.now() / M) * M - 30 * M;
      const volts = (s: number): number => (over.some(([a, b]) => s >= a && s < b) ? 215 : 200);
      for (let m = 0; m < 30; m++) {
        const part = Array.from({ length: 12 }, (_, i) => volts(m * 60 + i * 5));
        await pg.query(
          `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
           VALUES (to_timestamp($1::bigint / 1000.0), $2, $3, $4, $5, 12, 12, 0)`,
          [
            from + m * M,
            tag,
            part.reduce((a, b) => a + b) / 12,
            Math.min(...part),
            Math.max(...part),
          ],
        );
      }
      for (let s = seen; s < killed; s += 5) {
        now = from + s * SEC;
        await value(volts(s));
        await host.flush();
      }
      await stop();
      await pg.query(`UPDATE app.site_setting SET value = $2::jsonb WHERE key = $1`, [
        HEARTBEAT_KEY,
        JSON.stringify({ v: from }),
      ]);
      await start();
      await host.flush(60_000);
      await delay(0);
      const rows = (
        await pg.query(
          `SELECT started_at, incident_id FROM app.alarm WHERE rule_id = $1 ORDER BY started_at`,
          [ruleIds[0]],
        )
      ).rows as Any[];
      expect(rows).toHaveLength(began.length);
      rows.forEach((r, i) =>
        expect(Math.abs(r.started_at.getTime() - (from + (began[i]! + delayS) * SEC))).toBeLessThan(
          2 * M + 1,
        ),
      );
      const empty = await pg.query(
        `SELECT i.id FROM app.incident i
          WHERE NOT EXISTS (SELECT 1 FROM app.alarm a WHERE a.incident_id = i.id)`,
      );
      expect(empty.rows).toEqual([]);
    },
  );

  it('a stop while it is away leaves the last sign of life where it was', async () => {
    await fresh();
    const alive = async () =>
      (await pg.query('SELECT value FROM app.site_setting WHERE key = $1', [HEARTBEAT_KEY])).rows[0]
        .value.v as number;
    const before = await alive();
    line.set('cut');
    await value(215);
    now += 600 * SEC;
    const began = Date.now();
    await stop();
    expect(Date.now() - began).toBeLessThan(20_000);
    expect(await alive()).toBe(before);
  });
});
