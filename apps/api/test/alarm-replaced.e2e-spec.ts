import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { AlarmEngineService } from '../src/alarms/alarm-engine.service';
import { ScopeResolver } from '../src/alarms/scope-resolver';
import { AlarmInstanceRepository } from '../src/app-db/alarm.repositories';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const M = 60_000;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

/**
 * F-11 (R5-5, A1): the alarms of a replaced meter on PostgreSQL, with the links read from `app.meter_replacement`.
 * No save API is on main yet, so the link is written into the table.
 */
describe('alarms of a replaced meter (e2e)', () => {
  let fixture: Fixture;
  let pg: Client;
  let app: NestFastifyApplication | undefined;
  let host: AlarmEngineService;
  let ruleId = '';
  let engineerToken = '';
  /** Start of the current minute. */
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
  const reset = async () => {
    await stop();
    await pg.query('DELETE FROM app.meter_replacement');
    await pg.query(`UPDATE device SET enabled = true WHERE id = 'mtr-10'`);
    await pg.query('TRUNCATE app.alarm CASCADE');
    await pg.query('DELETE FROM app.incident');
    await pg.query('DELETE FROM sample_1m');
  };

  beforeAll(async () => {
    fixture = await createFixture(adminDsn as string);
    pg = new Client({ connectionString: fixture.dsn });
    await pg.connect();
    await pg.query(
      `INSERT INTO tag (device_id, key, unit, is_counter, meta) VALUES ('mtr-10', 'v_an', 'V', false, '{}')`,
    );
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

  const rebuild = async (): Promise<void> => {
    app!.get(ScopeResolver).invalidate();
    await host.requestRebuild();
    await host.flush();
  };
  const switchOff = () => pg.query(`UPDATE device SET enabled = false WHERE id = 'mtr-10'`);
  const saveLink = () =>
    pg.query(
      `INSERT INTO app.meter_replacement
         (id, site_id, node_id, old_device_id, new_device_id, old_end_at, new_start_at)
       VALUES (gen_random_uuid(), 's1', 'n1', 'mtr-10', 'empty-1', date_trunc('minute', now()), date_trunc('minute', now()))`,
    );
  /** An active alarm of the rule on mtr-10, as the live engine would have stored it. */
  const activeRow = async (): Promise<string> =>
    (
      await app!.get(AlarmInstanceRepository).pickup({
        siteId: 's1',
        ruleId,
        ruleRevision: 1,
        kind: 'threshold',
        level: 'hi',
        category: 'power_quality',
        deviceId: 'mtr-10',
        tagKey: 'v_an',
        priority: 'high',
        direction: 'high',
        unit: 'V',
        setpoint: 250,
        value: 270,
        at: new Date(B - M),
      })
    ).alarm.id;
  const row = async (id: string) =>
    (
      await pg.query(
        `SELECT state, suppressed, detail, acknowledged_at FROM app.alarm WHERE id = $1`,
        [id],
      )
    ).rows[0] as Body;
  const unacked = async (): Promise<string[]> => {
    const res = await app!.inject({
      method: 'GET',
      url: '/api/v1/alarms?view=unacked&siteId=s1',
      headers: { cookie: `${SESSION_COOKIE}=${engineerToken}` },
    });
    expect(res.statusCode).toBe(200);
    return (JSON.parse(res.body) as Body).items.map((a: Body) => a.id);
  };

  it('ends the hidden alarm once the replacement is stored; it stays to be acknowledged', async () => {
    await start();
    const id = await activeRow();
    await start(); // the engine takes the stored alarm over
    await switchOff();
    await rebuild();
    expect(await row(id)).toMatchObject({ state: 'active', suppressed: true });
    await saveLink();
    await rebuild();
    expect(await row(id)).toMatchObject({
      state: 'cleared',
      suppressed: false,
      detail: expect.objectContaining({ clearReason: 'meter_replaced' }),
      acknowledged_at: null,
    });
    expect(await unacked()).toContain(id);
  });

  it('ends it at the start when the replacement was stored while the API was down', async () => {
    await start();
    const id = await activeRow();
    await stop();
    await switchOff();
    await saveLink();
    await start();
    await host.flush();
    expect(await row(id)).toMatchObject({
      state: 'cleared',
      detail: expect.objectContaining({ clearReason: 'meter_replaced' }),
      acknowledged_at: null,
    });
    expect(await unacked()).toContain(id);
  });

  /** An ended, unacknowledged alarm of mtr-10, hidden because the meter was switched off; then an API restart. */
  const hiddenEnded = async (): Promise<string> => {
    await start();
    const id = await activeRow();
    await app!.get(AlarmInstanceRepository).dropout(id, new Date(B), 200);
    await start();
    await switchOff();
    await rebuild();
    expect(await row(id)).toMatchObject({ state: 'cleared', suppressed: true });
    await start();
    expect(await unacked()).not.toContain(id);
    return id;
  };
  const backToAcknowledge = async (id: string) => {
    expect(await row(id)).toMatchObject({
      state: 'cleared',
      suppressed: false,
      acknowledged_at: null,
    });
    expect(await unacked()).toContain(id);
  };

  it('brings a hidden ended alarm back when the link is saved after a restart', async () => {
    const id = await hiddenEnded();
    await saveLink();
    await rebuild();
    await backToAcknowledge(id);
    // and the next start leaves it as it is
    await start();
    await host.flush();
    await backToAcknowledge(id);
  });

  it('brings it back at the start when the link was saved while the API was down', async () => {
    const id = await hiddenEnded();
    await stop();
    await saveLink();
    await start();
    await host.flush();
    await backToAcknowledge(id);
  });

  it('without a replacement a switched-off meter keeps its alarm hidden, as before', async () => {
    await start();
    const id = await activeRow();
    await start();
    await switchOff();
    await rebuild();
    expect(await row(id)).toMatchObject({ state: 'active', suppressed: true });
  });
});
