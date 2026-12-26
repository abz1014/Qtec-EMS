import { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  CSRF_HEADER,
  CSRF_VALUE,
  ENERGY_HELD_TEXT,
  SESSION_COOKIE,
  type HeldEnergy,
} from '@qtech-ems/contracts';
import { Client } from 'pg';
import { AlarmEngineService } from '../src/alarms/alarm-engine.service';
import { ScopeResolver } from '../src/alarms/scope-resolver';
import { createApp } from '../src/app.factory';
import type { AppDbService, AppTx } from '../src/app-db/app-db.service';
import { UserRepository } from '../src/app-db/app.repositories';
import { PgEnergyReviewRepository, SavedReview } from '../src/app-db/pg-energy-review.repositories';
import { PasswordService } from '../src/auth/password.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const PW = 'Correct-Horse-Battery-1';
const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
const MINUTE = 60_000;

/**
 * Meters have no Max kW, so the limit is the 5000 kW fallback x 1.5: 125 kWh (kvarh) in one minute. The counters
 * are in Wh (VARh for one). The readings are one minute apart and lie 3 hours back, after a guard start the test moves 1 day back.
 */
describe('energy guard e2e (held readings and their review)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let db: Client;
  const tokens: Record<string, string> = {};
  const tags: Record<string, number> = {};
  const t0 = Math.floor((Date.now() - 3 * 60 * MINUTE) / MINUTE) * MINUTE;
  const at = (minute: number) => new Date(t0 + minute * MINUTE).toISOString();

  const call = (method: string, url: string, role: string, body?: unknown) =>
    app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      headers: { ...CSRF, cookie: `${SESSION_COOKIE}=${tokens[role]}` },
      ...(body !== undefined ? { payload: body as object } : {}),
    });

  /** Adds a meter with one counter and its readings, and computes its energy. */
  async function meter(id: string, values: number[], site = 's1', unit = 'Wh'): Promise<void> {
    await db.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ($1, $2, $1, 'generic', 20, 'tcp1', true)`,
      [id, site],
    );
    const r = await db.query<{ id: number }>(
      `INSERT INTO tag (device_id, key, unit, is_counter, meta) VALUES ($1, 'e_import', $2, true, '{}')
       RETURNING id`,
      [id, unit],
    );
    tags[id] = r.rows[0].id;
    for (const [i, v] of values.entries()) {
      await db.query(
        'INSERT INTO counter_reading (time, tag_id, value, quality) VALUES ($1, $2, $3, 0)',
        [at(i), tags[id], v],
      );
    }
    await db.query('SELECT ems_compute_energy_tag($1, $2::timestamptz, now())', [tags[id], at(-1)]);
  }

  /** Total of the meter in Wh, as stored. */
  const total = async (id: string): Promise<number> =>
    Number(
      (
        await db.query<{ n: string }>(
          'SELECT coalesce(sum(delta), 0) AS n FROM energy_1m WHERE tag_id = $1',
          [tags[id]],
        )
      ).rows[0].n,
    );

  /** The queued recount, as the 15-minute job runs it. */
  const recount = () => db.query(`CALL ems_late_data_job(0, '{}'::jsonb)`);

  const held = async (query: string, role = 'viewer'): Promise<HeldEnergy[]> => {
    const r = await call('GET', `/energy-guard/held?${query}`, role);
    expect(r.statusCode).toBe(200);
    return r.json().items as HeldEnergy[];
  };
  const openOf = async (id: string): Promise<HeldEnergy> => {
    const items = await held(`deviceId=${id}`);
    expect(items).toHaveLength(1);
    return items[0];
  };
  /** A decision, with the counter values the user was shown in `item`. */
  const decide = (item: HeldEnergy, role: string, body: object) =>
    call('POST', `/energy-guard/held/${item.id}/review`, role, {
      previousValue: item.previous.value,
      currentValue: item.current.value,
      ...body,
    });
  /**
   * Runs `during` while another session holds the lock of the energy calculation. The lock is let go after 8 s in
   * any case, so a decision that waits or retries for ever fails the test instead of hanging the run.
   */
  const whileLockHeld = async (during: () => Promise<void>): Promise<void> => {
    await db.query('BEGIN');
    let letGo: NodeJS.Timeout | undefined;
    try {
      await db.query('SELECT pg_advisory_xact_lock(297650028545)');
      letGo = setTimeout(() => void db.query('ROLLBACK'), 8000);
      await during();
    } finally {
      clearTimeout(letGo);
      await db.query('ROLLBACK');
    }
  };

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    // no background job runs during the test: the recounts are started by the test
    await db.query(
      `SELECT alter_job(job_id, next_start => now() + interval '1 day')
         FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    await db.query(`UPDATE energy_guard_setting SET effective_from = now() - interval '1 day'`);
    await db.query(`INSERT INTO site (id, name) VALUES ('s2', 'Second site')`);

    await meter('acc', [1000, 2000, 500_000, 501_000, 502_000]);
    await meter('rej', [1000, 2000, 900_000, 3000, 4000]);
    await meter('low', [5000, 800_000, 801_000, 802_000]);
    await meter('rep', [1000, 2000, 500_000, 501_000]);
    await meter('two', [1000, 2000, 500_000, 501_000]);
    await meter('busy', [1000, 2000, 500_000, 501_000]);
    await meter('old', [1000, 2000, 500_000, 501_000]);
    await meter('far', [1000, 2000, 500_000, 501_000], 's2');
    await meter('hag', [1000, 2000, 900_000, 500_000, 501_000]);
    await meter('var', [1000, 2000, 500_000, 501_000], 's1', 'VARh');
    // retired after its readings were taken
    await db.query(`UPDATE device SET enabled = false WHERE id = 'old'`);
    await db.query(
      `INSERT INTO app.device_retirement (device_id, retired_at, set_by) VALUES ('old', now(), 'test')`,
    );

    app = await createApp(
      {
        databaseUrl: fixture.dsn,
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'on',
        liveUrl: undefined,
      },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const users = app.get(UserRepository);
    const hash = await app.get(PasswordService).hash(PW);
    for (const name of ['viewer', 'operator', 'engineer', 'admin', 'admin2'] as const) {
      const role = name === 'admin2' ? 'admin' : name;
      await users.create({ username: `u-${name}`, displayName: name, role, passwordHash: hash });
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: CSRF,
        payload: { username: `u-${name}`, password: PW },
      });
      const cookie = ([] as string[])
        .concat(res.headers['set-cookie'] as string[])
        .find((x) => x?.startsWith(`${SESSION_COOKIE}=`));
      tokens[name] = (cookie as string).split(';')[0].slice(SESSION_COOKIE.length + 1);
    }
  });

  afterAll(async () => {
    await app?.close();
    await db?.end();
    await fixture?.drop();
  });

  it('lists the open jumps of both sites, filtered and paged', async () => {
    const all = await call('GET', '/energy-guard/held?pageSize=3', 'viewer');
    expect(all.json()).toMatchObject({ total: 10, page: 1, pageSize: 3 });
    expect(all.json().items).toHaveLength(3);
    const p4 = await call('GET', '/energy-guard/held?pageSize=3&page=4', 'viewer');
    expect(p4.json().items).toHaveLength(1);

    expect((await held('siteId=s2')).map((x) => [x.siteName, x.deviceId])).toEqual([
      ['Second site', 'far'],
    ]);
    expect(await held('siteId=s1&pageSize=100')).toHaveLength(9);
    expect(await held('siteId=nowhere')).toEqual([]);
    // several meters at once, as the note on a chart asks for them
    expect(
      (await held('deviceIds=acc,low,nobody&pageSize=100')).map((x) => x.deviceId).sort(),
    ).toEqual(['acc', 'low']);
    expect(await held('deviceIds=nobody')).toEqual([]);
    const many = (n: number) => Array.from({ length: n }, (_, i) => `m${i}`).join(',');
    for (const path of ['held', 'reviews']) {
      const get = (n: number) =>
        call('GET', `/energy-guard/${path}?deviceIds=${many(n)}`, 'viewer');
      expect((await get(1000)).statusCode).toBe(200);
      expect((await get(1001)).statusCode).toBe(400);
    }
    // from/to filter the later reading: 'acc' jumps at minute 2, 'low' at minute 1
    expect((await held(`to=${at(2)}`)).map((x) => x.deviceId)).toEqual(['low']);
    expect(await held(`from=${at(3)}`)).toEqual([]);

    expect(await openOf('acc')).toMatchObject({
      status: 'open',
      unit: 'Wh',
      previous: { time: at(1), value: 2000 },
      current: { time: at(2), value: 500_000 },
      jump: 498,
      jumpUnit: 'kWh',
      limit: 5000,
      limitUnit: 'kW',
      tolerance: 1.5,
      allowed: 125,
      limitSource: 'default',
      review: null,
    });
    expect(await openOf('var')).toMatchObject({
      unit: 'VARh',
      jump: 498,
      jumpUnit: 'kvarh',
      limitUnit: 'kvar',
    });
    expect(await openOf('old')).toMatchObject({ deviceEnabled: false });
    expect((await openOf('old')).retiredAt).not.toBeNull();
    for (const q of [
      'status=all',
      'page=0',
      'pageSize=201',
      'from=today',
      `from=${at(2)}&to=${at(1)}`,
    ]) {
      expect((await call('GET', `/energy-guard/held?${q}`, 'viewer')).statusCode).toBe(400);
    }
    expect((await app.inject({ url: '/api/v1/energy-guard/held' })).statusCode).toBe(401);
  });

  it('shows one jump with the readings around it; 404 and 400 for other ids', async () => {
    const item = await openOf('acc');
    const r = await call('GET', `/energy-guard/held/${item.id}`, 'viewer');
    expect(r.statusCode).toBe(200);
    expect(
      r.json().readings.map((x: { value: number; role: string | null }) => [x.value, x.role]),
    ).toEqual([
      [1000, null],
      [2000, 'previous'],
      [500_000, 'current'],
      [501_000, null],
      [502_000, null],
    ]);
    const gone = await call('GET', '/energy-guard/held/1.2.3', 'viewer');
    expect(gone.statusCode).toBe(404);
    expect(gone.json().message).toBe(
      'This reading is no longer waiting for review. It may have changed; reload the list.',
    );
    expect((await call('GET', '/energy-guard/held/abc', 'viewer')).statusCode).toBe(400);
  });

  it('viewer and operator get 403; bad input is 400; nothing is recorded', async () => {
    const item = await openOf('acc');
    const ok = { decision: 'accept', note: 'checked' };
    for (const role of ['viewer', 'operator']) {
      expect((await decide(item, role, ok)).statusCode).toBe(403);
    }
    for (const body of [
      { decision: 'accept', note: '' },
      { decision: 'accept', note: '   ' },
      { decision: 'accept' },
      { decision: 'accept', note: 'x'.repeat(501) },
      { decision: 'maybe', note: 'n' },
      { decision: 'reject', note: 'n' },
      { decision: 'accept', wrongReading: 'current', note: 'n' },
      { ...ok, reviewedBy: 'someone else' },
      { decision: 'meter_replaced', note: 'new meter' },
    ]) {
      const r = await decide(item, 'engineer', body);
      expect(r.statusCode).toBe(400);
      // plain sentences, no field paths or checker text
      expect(r.json().message).not.toMatch(/Invalid|expected|^[a-zA-Z]+: /);
    }
    const replaced = await decide(item, 'admin', { decision: 'meter_replaced', note: 'n' });
    expect(replaced.json().message).toContain('Meter replacement cannot be recorded here yet');
    expect((await decide(item, 'engineer', { decision: 'accept' })).json().message).toBe(
      'Write a note of 1 to 500 characters.',
    );
    expect((await decide({ ...item, id: '1.2.3' }, 'engineer', ok)).statusCode).toBe(404);
    expect((await db.query('SELECT 1 FROM energy_guard_review')).rowCount).toBe(0);
  });

  it('accept: the jump is counted by the queued recount; other meters do not change', async () => {
    const item = await openOf('acc');
    expect(await total('acc')).toBe(3000);
    const others = await total('rep');
    const r = await decide(item, 'engineer', { decision: 'accept', note: ' large motor test ' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      id: item.id,
      status: 'reviewed',
      review: {
        decision: 'accept',
        wrongReading: null,
        reviewedBy: 'engineer',
        note: 'large motor test',
        totals: { status: 'pending' },
        heldAgainId: null,
      },
    });
    // counted from the time of the decision
    const review = r.json().review;
    expect(Date.parse(review.totals.expectedBy) - Date.parse(review.reviewedAt)).toBe(15 * MINUTE);
    expect(await total('acc')).toBe(3000);

    // The 5-minute calculation drops the held row and counts the minutes, but leaves the hourly rows: the totals
    // are not all right until the queued recount has run.
    await db.query('SELECT ems_compute_energy($1::timestamptz, now())', [at(-1)]);
    expect(await total('acc')).toBe(501_000);
    expect(
      (await db.query('SELECT 1 FROM energy_held WHERE tag_id = $1', [tags.acc])).rowCount,
    ).toBe(0);
    const between = await call('GET', `/energy-guard/held/${item.id}`, 'viewer');
    expect(between.json().review.totals.status).toBe('pending');
    expect(between.json()).toMatchObject({ limitSource: 'default', heldAt: item.heldAt });

    await recount();
    expect(await total('acc')).toBe(501_000);
    expect(await total('rep')).toBe(others);
    const done = await call('GET', `/energy-guard/held/${item.id}`, 'viewer');
    expect(done.json().review.totals).toEqual({ status: 'updated', expectedBy: null });
    expect(item.heldAt).not.toBeNull();
    expect(done.json()).toMatchObject({ limitSource: 'default', heldAt: item.heldAt });
    expect(await held('deviceId=acc')).toEqual([]);
    expect((await held('status=reviewed&deviceId=acc')).map((x) => x.id)).toEqual([item.id]);

    // a second decision, after the held row is gone: 409 with who decided
    const again = await decide(item, 'admin', {
      decision: 'reject',
      wrongReading: 'current',
      note: 'late',
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().message).toBe('Already accepted by engineer.');
    expect(again.json().details.review).toMatchObject({
      decision: 'accept',
      reviewedBy: 'engineer',
    });

    const audit = await db.query(
      `SELECT actor_name, target_id, detail FROM app.audit_event WHERE action = 'energy_held_review'`,
    );
    expect(audit.rows).toEqual([
      {
        actor_name: 'u-engineer',
        target_id: 'acc',
        detail: expect.objectContaining({
          decision: 'accept',
          note: 'large motor test',
          jump: 498,
          jumpUnit: 'kWh',
          previousValue: 2000,
          currentValue: 500_000,
          unit: 'Wh',
          limit: 5000,
          limitUnit: 'kW',
        }),
      },
    ]);
  });

  it('reject the later reading: energy is counted between the good readings around it', async () => {
    const item = await openOf('rej');
    expect(await total('rej')).toBe(2000);
    const r = await decide(item, 'admin', {
      decision: 'reject',
      wrongReading: 'current',
      note: 'spike',
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().review).toMatchObject({ wrongReading: 'current', reviewedBy: 'admin' });
    await recount();
    expect(await total('rej')).toBe(3000);
    const done = await call('GET', `/energy-guard/held/${item.id}`, 'viewer');
    expect(done.json().review).toMatchObject({
      totals: { status: 'updated' },
      heldAgainId: null,
    });
    expect(
      done
        .json()
        .readings.filter((x: { rejected: boolean }) => x.rejected)
        .map((x: { value: number }) => x.value),
    ).toEqual([900_000]);
  });

  it('reject the earlier reading', async () => {
    const item = await openOf('low');
    expect(await total('low')).toBe(2000);
    const r = await decide(item, 'engineer', {
      decision: 'reject',
      wrongReading: 'previous',
      note: 'bad first value',
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().review.wrongReading).toBe('previous');
    await recount();
    expect(await total('low')).toBe(2000);
    expect(await held('deviceId=low')).toEqual([]);
  });

  it('a stored meter replacement stays readable and changes no total', async () => {
    const item = await openOf('rep');
    const before = await total('rep');
    // stored by the database function; the API refuses to record one (tested above)
    await db.query(
      `SELECT ems_energy_review(tag_id, prev_time, 'meter_replaced', NULL, 'installer', 'new meter')
         FROM energy_held WHERE tag_id = $1`,
      [tags.rep],
    );
    const r = await call('GET', `/energy-guard/held/${item.id}`, 'viewer');
    expect(r.json().review).toMatchObject({
      decision: 'meter_replaced',
      totals: { status: 'unchanged', expectedBy: null },
    });
    await recount();
    await db.query('SELECT ems_compute_energy_tag($1, $2::timestamptz, now())', [tags.rep, at(-1)]);
    expect(await total('rep')).toBe(before);
    expect(await held('deviceId=rep')).toEqual([]);
  });

  it('a rejection whose stretch is still too large says it was held again', async () => {
    const item = await openOf('hag');
    const r = await decide(item, 'engineer', {
      decision: 'reject',
      wrongReading: 'current',
      note: 'spike',
    });
    expect(r.statusCode).toBe(200);
    await recount();
    const again = await openOf('hag');
    expect(again).toMatchObject({ previous: { value: 2000 }, current: { value: 500_000 } });
    const done = await call('GET', `/energy-guard/held/${item.id}`, 'viewer');
    expect(done.json().review).toMatchObject({
      totals: { status: 'updated' },
      heldAgainId: again.id,
      heldAgainOpen: true,
    });
    expect((await decide(again, 'engineer', { decision: 'accept', note: 'n' })).statusCode).toBe(
      200,
    );
    const later = await call('GET', `/energy-guard/held/${item.id}`, 'viewer');
    expect(later.json().review).toMatchObject({ heldAgainId: again.id, heldAgainOpen: false });
  });

  it('a reactive counter keeps its units after the recount', async () => {
    const item = await openOf('var');
    expect((await decide(item, 'engineer', { decision: 'accept', note: 'n' })).statusCode).toBe(
      200,
    );
    await recount();
    const done = await call('GET', `/energy-guard/held/${item.id}`, 'viewer');
    expect(done.json()).toMatchObject({ jump: 498, jumpUnit: 'kvarh', limitUnit: 'kvar' });
    expect(await total('var')).toBe(500_000);
  });

  it('two decisions at once: one wins, the other is told who decided', async () => {
    const item = await openOf('two');
    const [a, b] = await Promise.all([
      decide(item, 'admin2', { decision: 'accept', note: 'a' }),
      decide(item, 'admin', { decision: 'reject', wrongReading: 'current', note: 'b' }),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    const winner = a.statusCode === 200 ? 'admin2' : 'admin';
    const loser = a.statusCode === 200 ? b : a;
    expect(loser.json().details.review.reviewedBy).toBe(winner);
    expect(
      (await db.query('SELECT 1 FROM energy_guard_review WHERE tag_id = $1', [tags.two])).rowCount,
    ).toBe(1);
  });

  it('a retired meter is reviewed like any other', async () => {
    const item = await openOf('old');
    expect((await decide(item, 'engineer', { decision: 'accept', note: 'real' })).statusCode).toBe(
      200,
    );
    await recount();
    expect(await total('old')).toBe(500_000);
  });

  it('503 and nothing saved while the energy calculation holds its lock', async () => {
    const item = await openOf('busy');
    await whileLockHeld(async () => {
      const r = await decide(item, 'engineer', { decision: 'accept', note: 'n' });
      expect(r.statusCode).toBe(503);
      expect(r.json().message).toBe(
        'The energy figures are being updated. Nothing was saved; try again in a minute.',
      );
    });
    expect((await openOf('busy')).review).toBeNull();
  });

  it('a changed value after an accept is open again; the record keeps the old unit', async () => {
    const [done] = await held('status=reviewed&deviceId=acc');
    await db.query('UPDATE counter_reading SET value = 600000 WHERE tag_id = $1 AND time = $2', [
      tags.acc,
      at(2),
    ]);
    await db.query('SELECT ems_compute_energy_tag($1, $2::timestamptz, now())', [tags.acc, at(-1)]);
    const open = await openOf('acc');
    expect(open).toMatchObject({ id: done.id, status: 'open', current: { value: 600_000 } });
    const got = await call('GET', `/energy-guard/held/${done.id}`, 'viewer');
    expect(got.json()).toMatchObject({ status: 'open', review: null });
    // the user still has the old values on the screen: nothing is saved
    const stale = await decide(done, 'engineer', { decision: 'accept', note: 'n' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().message).toBe(
      'The counter readings have changed since you opened this. Nothing was saved; reload the list.',
    );
    expect(
      (await db.query('SELECT 1 FROM energy_guard_review WHERE tag_id = $1', [tags.acc])).rowCount,
    ).toBe(1);
    // one wrong value is enough, also when the other one is right
    const half = await decide(open, 'engineer', {
      decision: 'accept',
      note: 'n',
      previousValue: 1,
    });
    expect(half.statusCode).toBe(409);
    expect(half.json().message).toContain('counter readings have changed');
    expect((await openOf('acc')).review).toBeNull();
    // a unit corrected later does not change what was reviewed
    await db.query(`UPDATE tag SET unit = 'kWh' WHERE id = $1`, [tags.acc]);
    const [old] = await held('status=reviewed&deviceId=acc');
    expect(old.review).toMatchObject({ totals: { status: 'held_again' }, heldAgainId: open.id });
    expect(old).toMatchObject({ unit: 'Wh', jumpUnit: 'kWh', jump: 498, limitSource: 'default' });
    await db.query(`UPDATE tag SET unit = 'Wh' WHERE id = $1`, [tags.acc]);
  });

  it('waiting decisions leave the connections free for everyone else', async () => {
    const item = await openOf('busy');
    await whileLockHeld(async () => {
      const waiting = [1, 2, 3, 4, 5, 6].map(() =>
        decide(item, 'engineer', { decision: 'accept', note: 'n' }).then((r) => r),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      const started = Date.now();
      expect((await call('GET', '/devices', 'viewer')).statusCode).toBe(200);
      const signIn = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: CSRF,
        payload: { username: 'u-operator', password: PW },
      });
      expect(signIn.statusCode).toBe(200);
      expect(Date.now() - started).toBeLessThan(1500);
      for (const r of await Promise.all(waiting)) {
        expect(r.statusCode).toBe(503);
        expect(r.json().message).toContain('Nothing was saved');
      }
    });
  });

  it('the log lists the decisions newest first, per site and time', async () => {
    const r = await call('GET', '/energy-guard/reviews', 'viewer');
    const items = r.json().items as HeldEnergy[];
    expect(items.map((x) => x.deviceId)).toEqual([
      'old',
      'two',
      'var',
      'hag',
      'hag',
      'rep',
      'low',
      'rej',
      'acc',
    ]);
    expect(items.every((x) => x.review?.note && x.review.reviewedBy && x.review.reviewedAt)).toBe(
      true,
    );
    expect((await call('GET', '/energy-guard/reviews?siteId=s2', 'viewer')).json().total).toBe(0);
    const since = items[1].review!.reviewedAt;
    expect((await call('GET', `/energy-guard/reviews?to=${since}`, 'viewer')).json().total).toBe(7);
  });

  it('a record without unit and limit source falls back to the tag unit and says no source', async () => {
    await db.query(
      `INSERT INTO energy_guard_review (tag_id, device_id, decision, prev_time, prev_value, cur_time, cur_value,
                                        jump_kwh, limit_kw, tolerance, reviewed_by, note)
       VALUES ($1, 'busy', 'accept', $2, 1, $3, 2, 498, 5000, 1.5, 'old', 'old record')`,
      [tags.busy, at(-20), at(-19)],
    );
    const [old] = await held('status=reviewed&deviceId=busy');
    expect(old).toMatchObject({ unit: 'Wh', jumpUnit: 'kWh', limitSource: null, heldAt: null });
  });

  it('an accept is not "updated" when a later reading in the same minute holds the jump again', async () => {
    await meter('min', [1000, 2000, 500_000, 501_000]);
    const item = await openOf('min');
    expect((await decide(item, 'engineer', { decision: 'accept', note: 'real' })).statusCode).toBe(
      200,
    );
    await recount();
    expect(await total('min')).toBe(500_000);
    const later = new Date(Date.parse(at(2)) + 30_000).toISOString();
    await db.query(
      'INSERT INTO counter_reading (time, tag_id, value, quality) VALUES ($1, $2, 500500, 0)',
      [later, tags.min],
    );
    await db.query('SELECT ems_compute_energy_tag($1, $2::timestamptz, now())', [tags.min, at(-1)]);
    expect(await total('min')).toBe(1500);
    const again = await openOf('min');
    expect(again).toMatchObject({ current: { time: later, value: 500_500 } });
    const done = await call('GET', `/energy-guard/held/${item.id}`, 'viewer');
    expect(done.json().review).toMatchObject({
      totals: { status: 'held_again', expectedBy: null },
      heldAgainId: again.id,
    });
  });

  it('a reject names the jump it closed; that one says why on GET and on POST', async () => {
    await meter('nbr', [1000, 900_000, 1_800_000]);
    const [second, first] = await held('deviceId=nbr');
    const rejected = await decide(first, 'admin', {
      decision: 'reject',
      wrongReading: 'current',
      note: 'spike',
    });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json().alsoClosed).toEqual([second.id]);
    expect(await held('deviceId=nbr')).toEqual([]);
    for (const r of [
      await call('GET', `/energy-guard/held/${second.id}`, 'viewer'),
      await decide(second, 'engineer', { decision: 'accept', note: 'n' }),
    ]) {
      expect(r.statusCode).toBe(409);
      expect(r.json()).toMatchObject({
        message: 'One of its two readings was rejected by admin.',
        details: { reviewedId: first.id, review: { reviewedBy: 'admin', decision: 'reject' } },
      });
    }
  });

  it('two held jumps in a row: with only the first accepted, it is not "held again"', async () => {
    await meter('row', [1000, 900_000, 1_800_000]);
    const [second, first] = await held('deviceId=row');
    expect((await decide(first, 'engineer', { decision: 'accept', note: 'real' })).statusCode).toBe(
      200,
    );
    await recount();
    const done = (await call('GET', `/energy-guard/held/${first.id}`, 'viewer')).json();
    expect(done.review).toMatchObject({ totals: { status: 'updated' }, heldAgainId: null });
    expect((await openOf('row')).id).toBe(second.id);
  });

  it('after a unit correction every reading has its unit, the copy is the one shown, and rejected stays right', async () => {
    const [before] = await held('status=reviewed&deviceId=low');
    // what the unit correction (F-5) does: the readings are multiplied, the tag gets the unit, the decision is copied
    await db.query('UPDATE counter_reading SET value = value * 1000 WHERE tag_id = $1', [tags.low]);
    await db.query(`UPDATE tag SET unit = 'VARh' WHERE id = $1`, [tags.low]);
    const readings = async () =>
      (await call('GET', `/energy-guard/held/${before.id}`, 'viewer')).json();
    // no copy yet: the record is in the old unit, the readings say theirs, and the changed value is not "rejected"
    const uncopied = await readings();
    expect(uncopied).toMatchObject({ unit: 'Wh', previous: { value: 5000 } });
    expect(uncopied.readings[0]).toMatchObject({ value: 5_000_000, unit: 'VARh', rejected: false });

    await db.query(
      `INSERT INTO energy_guard_review (tag_id, device_id, decision, prev_time, prev_value, cur_time, cur_value,
                                        jump_kwh, limit_kw, tolerance, rejected_time, rejected_value, reviewed_by,
                                        reviewed_at, note, held_at, unit, limit_source)
       SELECT tag_id, device_id, decision, prev_time, prev_value * 1000, cur_time, cur_value * 1000,
              jump_kwh * 1000, limit_kw, tolerance, rejected_time, rejected_value * 1000, reviewed_by,
              reviewed_at, 'carried over: ' || note, held_at, 'VARh', limit_source
         FROM energy_guard_review WHERE tag_id = $1`,
      [tags.low],
    );
    const copied = await readings();
    expect(copied).toMatchObject({ unit: 'VARh', previous: { value: 5_000_000 } });
    expect(copied.review.note).toContain('carried over');
    expect(copied.readings[0]).toMatchObject({ value: 5_000_000, unit: 'VARh', rejected: true });
    const rows = await held('status=reviewed&deviceId=low');
    expect(rows.map((x) => x.id)).toEqual([before.id, before.id]);
    expect(new Set(rows.map((x) => x.review!.id)).size).toBe(2);
  });

  it('keeps both readings of the jump with more than 50 readings between them', async () => {
    await meter('gap', [1000]);
    // 60 bad-minute readings cannot exist in one calculation pair, so the record is written directly
    for (let i = 1; i <= 60; i++) {
      await db.query(
        'INSERT INTO counter_reading (time, tag_id, value, quality) VALUES ($1, $2, $3, 0)',
        [new Date(Date.parse(at(0)) + i * 1000).toISOString(), tags.gap, 1000 + i],
      );
    }
    const end = new Date(Date.parse(at(0)) + 61_000).toISOString();
    await db.query(
      'INSERT INTO counter_reading (time, tag_id, value, quality) VALUES ($1, $2, 900000, 0)',
      [end, tags.gap],
    );
    await db.query(
      `INSERT INTO energy_guard_review (tag_id, device_id, decision, prev_time, prev_value, cur_time, cur_value,
                                        jump_kwh, limit_kw, tolerance, reviewed_by, note)
       VALUES ($1, 'gap', 'accept', $2, 1000, $3, 900000, 899, 5000, 1.5, 'u', 'n')`,
      [tags.gap, at(0), end],
    );
    const [row] = await held('status=reviewed&deviceId=gap');
    const r = await call('GET', `/energy-guard/held/${row.id}`, 'viewer');
    const list = r.json().readings as { value: number; role: string | null }[];
    expect(list.filter((x) => x.role).map((x) => [x.role, x.value])).toEqual([
      ['previous', 1000],
      ['current', 900_000],
    ]);
    expect(list).toHaveLength(50);
  });

  it('a saved decision has its audit entry even when it cannot be read back', async () => {
    await meter('lost', [1000, 2000, 500_000, 501_000]);
    const item = await openOf('lost');
    const spy = jest
      .spyOn(app.get(PgEnergyReviewRepository), 'byReviewId')
      .mockRejectedValueOnce(new Error('connection lost'));
    const r = await decide(item, 'engineer', { decision: 'accept', note: 'n' });
    spy.mockRestore();
    expect(r.statusCode).toBe(500);
    expect(r.json().message).toBe(
      'Your decision was saved, but it could not be shown. Reload the page.',
    );
    const count = async (sql: string) => (await db.query(sql)).rowCount;
    expect(await count(`SELECT 1 FROM energy_guard_review WHERE device_id = 'lost'`)).toBe(1);
    expect(
      await count(
        `SELECT 1 FROM app.audit_event WHERE action = 'energy_held_review' AND target_id = 'lost'`,
      ),
    ).toBe(1);
  });

  it('a kVAh meter has its limit in kVA; the list says which site', async () => {
    await meter('vah', [1000, 2000, 500_000, 501_000], 's2', 'VAh');
    expect(await openOf('vah')).toMatchObject({
      siteId: 's2',
      siteName: 'Second site',
      unit: 'VAh',
      jumpUnit: 'kVAh',
      limitUnit: 'kVA',
    });
  });

  it('after two rejections in a row the first one points to the stretch that still waits', async () => {
    await meter('rr', [1000, 2000, 900_000, 500_000, 501_000]);
    const first = await openOf('rr');
    const reject = { decision: 'reject', wrongReading: 'current', note: 'spike' };
    expect((await decide(first, 'engineer', reject)).statusCode).toBe(200);
    await recount();
    const second = await openOf('rr');
    expect((await decide(second, 'engineer', reject)).statusCode).toBe(200);
    await recount();
    const third = await openOf('rr');
    expect(third).toMatchObject({ previous: { value: 2000 }, current: { value: 501_000 } });
    const done = await call('GET', `/energy-guard/held/${first.id}`, 'viewer');
    expect(done.json().review).toMatchObject({ heldAgainId: third.id, heldAgainOpen: true });
  });

  it('after two accepts in a row the first one points to the jump that still waits', async () => {
    await meter('aa', [1000, 2000, 500_000]);
    const accept = { decision: 'accept', note: 'real' };
    const late = async (seconds: number, value: number) => {
      await db.query(
        'INSERT INTO counter_reading (time, tag_id, value, quality) VALUES ($1, $2, $3, 0)',
        [new Date(Date.parse(at(2)) + seconds * 1000).toISOString(), tags.aa, value],
      );
      await db.query('SELECT ems_compute_energy_tag($1, $2::timestamptz, now())', [
        tags.aa,
        at(-1),
      ]);
      return openOf('aa');
    };
    const first = await openOf('aa');
    expect((await decide(first, 'engineer', accept)).statusCode).toBe(200);
    await recount();
    const second = await late(30, 500_500);
    expect((await decide(second, 'engineer', accept)).statusCode).toBe(200);
    await recount();
    const third = await late(45, 500_900);
    const done = await call('GET', `/energy-guard/held/${first.id}`, 'viewer');
    expect(done.json().review).toMatchObject({
      totals: { status: 'held_again' },
      heldAgainId: third.id,
      heldAgainOpen: true,
    });
  });

  it('keeps the microseconds of the readings, so the rejection finds them', async () => {
    await meter('micro', []);
    const times = ['123456', '123457', '123458'].map((f, i) => at(i).replace('000Z', `${f}Z`));
    for (const [i, v] of [1000, 2000, 500_000].entries()) {
      await db.query(
        'INSERT INTO counter_reading (time, tag_id, value, quality) VALUES ($1, $2, $3, 0)',
        [times[i], tags.micro, v],
      );
    }
    await db.query('SELECT ems_compute_energy_tag($1, $2::timestamptz, now())', [
      tags.micro,
      at(-1),
    ]);
    const item = await openOf('micro');
    expect(item.id).toMatch(/123457\.\d+123458$/);
    const r = await decide(item, 'engineer', {
      decision: 'reject',
      wrongReading: 'current',
      note: 'spike',
    });
    expect(r.statusCode).toBe(200);
    const done = await call('GET', `/energy-guard/held/${item.id}`, 'viewer');
    expect(done.json().readings.map((x: { rejected: boolean }) => x.rejected)).toEqual([
      false,
      false,
      true,
    ]);
  });

  it('a reject does not list a jump that was already accepted as closed by it', async () => {
    await meter('mix', [1000, 900_000, 1_800_000]);
    const [second, first] = await held('deviceId=mix');
    expect((await decide(first, 'engineer', { decision: 'accept', note: 'real' })).statusCode).toBe(
      200,
    );
    const r = await decide(second, 'admin', {
      decision: 'reject',
      wrongReading: 'previous',
      note: 'spike',
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().alsoClosed).toEqual([]);
  });

  it('an accept points to the jump that still waits, not to an earlier decided one', async () => {
    await meter('order', [1000]);
    const insert = async (minute: number, value: number) =>
      db.query(
        'INSERT INTO counter_reading (time, tag_id, value, quality) VALUES ($1, $2, $3, 0)',
        [at(minute), tags.order, value],
      );
    const calculate = () =>
      db.query('SELECT ems_compute_energy_tag($1, $2::timestamptz, now())', [tags.order, at(-1)]);
    const accept = { decision: 'accept', note: 'real' };
    await insert(10, 5_000_000);
    await calculate();
    const first = await openOf('order');
    expect((await decide(first, 'engineer', accept)).statusCode).toBe(200);
    await recount();
    await insert(2, 2000);
    await insert(3, 900_000);
    await insert(5, 901_000);
    await insert(6, 4_900_000);
    await calculate();
    const [later, earlier] = await held('deviceId=order');
    expect((await decide(earlier, 'engineer', accept)).statusCode).toBe(200);
    const done = await call('GET', `/energy-guard/held/${first.id}`, 'viewer');
    expect(done.json().review).toMatchObject({ heldAgainId: later.id, heldAgainOpen: true });
  });

  it('after two rejections and an accept the first one points to the accepted stretch', async () => {
    await meter('chain', [1000, 2000, 900_000, 500_000, 501_000]);
    const first = await openOf('chain');
    const reject = { decision: 'reject', wrongReading: 'current', note: 'spike' };
    expect((await decide(first, 'engineer', reject)).statusCode).toBe(200);
    await recount();
    const second = await openOf('chain');
    expect((await decide(second, 'engineer', reject)).statusCode).toBe(200);
    await recount();
    const third = await openOf('chain');
    expect((await decide(third, 'engineer', { decision: 'accept', note: 'real' })).statusCode).toBe(
      200,
    );
    await recount();
    const done = await call('GET', `/energy-guard/held/${first.id}`, 'viewer');
    expect(done.json().review).toMatchObject({ heldAgainId: third.id, heldAgainOpen: false });
  });

  it('works with the rights of the API role (ems_app_rw) only', async () => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query('SET ROLE ems_app_rw');
      await c.query('SET search_path = app');
      const tx: AppTx = {
        query: async (text, p = []) => (await c.query(text, p as unknown[])).rows,
        execute: async (text, p = []) => (await c.query(text, p as unknown[])).rowCount ?? 0,
      };
      const limited = {
        ...tx,
        transaction: async <R>(fn: (t: AppTx) => Promise<R>): Promise<R> => {
          await c.query('BEGIN');
          try {
            const res = await fn(tx);
            await c.query('COMMIT');
            return res;
          } catch (err) {
            await c.query('ROLLBACK');
            throw err;
          }
        },
      } as unknown as AppDbService;
      const repo = new PgEnergyReviewRepository(limited);
      const { rows } = await repo.list('open', 'cur_time', { deviceId: 'far' }, 10, 0);
      const key = { tagId: rows[0].tag_id, prevUs: rows[0].prev_us, curUs: rows[0].cur_us };
      expect(await repo.readings(key, 10)).toHaveLength(4);
      const request = {
        decision: 'accept' as const,
        wrongReading: null,
        by: 'limited',
        note: 'n',
        previousValue: Number(rows[0].prev_value),
        currentValue: Number(rows[0].cur_value),
      };
      const saved = (await repo.review(key, request)) as SavedReview;
      expect(await repo.byReviewId(saved.reviewId)).toMatchObject({ reviewed_by: 'limited' });
      expect(await repo.find(key)).toMatchObject({
        reviewed_by: 'limited',
        recount_waiting: true,
        limit_source: 'default',
      });
      expect(await repo.review(key, request)).toBe('not_held');
      expect((await repo.decidedBy(key))?.reviewed_by).toBe('limited');
    } finally {
      await c.end();
    }
  });

  it('raises one Medium alarm per meter with held readings, also for 30,000 of them (N-42)', async () => {
    const host = app.get(AlarmEngineService);
    await meter('held', [1000, 2000, 500_000, 501_000]);
    // meters added by the tests are not in the cached directory yet
    app.get(ScopeResolver).invalidate();
    await host.requestRebuild();
    const alarms = async () => {
      await host.pollHeldReadings();
      await host.flush();
      const r = await call('GET', '/alarms?view=active&siteId=s1', 'viewer');
      expect(r.statusCode).toBe(200);
      const all = (r.json().items ?? r.json().alarms) as Record<string, string>[];
      return all.filter((a) => a['ruleName']!.startsWith(ENERGY_HELD_TEXT));
    };
    const ofHeld = async () => (await alarms()).filter((a) => a['deviceId'] === 'held');

    // one alarm for each enabled meter that has an open jump; none for the retired one
    const open = await db.query<{ device_id: string }>(
      `SELECT DISTINCT h.device_id FROM energy_held_open h
         JOIN device d ON d.id = h.device_id WHERE d.enabled ORDER BY 1`,
    );
    const first = await alarms();
    expect(first).toHaveLength(open.rows.length);
    // a second site's meter has no name here: built-in alarms belong to the first site (as before)
    const named = first.flatMap((a) => (a['deviceId'] ? [a['deviceId']] : []));
    const firstSite = await db.query<{ id: string }>(`SELECT id FROM device WHERE site_id = 's1'`);
    expect(named.sort()).toEqual(
      open.rows.map((r) => r.device_id).filter((d) => firstSite.rows.some((x) => x.id === d)),
    );
    expect(open.rows.map((r) => r.device_id)).not.toContain('old');
    expect(await ofHeld()).toMatchObject([
      { priority: 'medium', ruleName: `${ENERGY_HELD_TEXT}: 1 waiting` },
    ]);
    const id = (await ofHeld())[0]!['id'];

    await db.query(
      `INSERT INTO energy_held (tag_id, prev_time, cur_time, prev_value, cur_value, delta, span_minutes,
                                status, jump_kwh, limit_kw, tolerance, limit_source)
       SELECT $1, t, t + interval '1 second', 0, 200000, 200000, 1, 0, 200, 100, 1.5, 'default'
         FROM (SELECT now() - interval '30 days' + n * interval '1 minute' AS t
                 FROM generate_series(1, 30000) n) x`,
      [tags.held],
    );
    const started = Date.now();
    const many = await ofHeld();
    expect(Date.now() - started).toBeLessThan(5000);
    expect(many).toMatchObject([{ id, ruleName: `${ENERGY_HELD_TEXT}: 30001 waiting` }]);

    await db.query('DELETE FROM energy_held WHERE tag_id = $1 AND prev_value = 0', [tags.held]);
    const item = await openOf('held');
    expect((await decide(item, 'engineer', { decision: 'accept', note: 'real' })).statusCode).toBe(
      200,
    );
    expect(await ofHeld()).toEqual([]);
  }, 120_000);
});
