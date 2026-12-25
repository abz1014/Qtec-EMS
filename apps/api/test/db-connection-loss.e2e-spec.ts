/** The line to the database is cut, comes back and goes silent under a running API (no restart in between). */
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  CSRF_HEADER,
  CSRF_VALUE,
  ENERGY_HELD_TEXT,
  SESSION_COOKIE,
  type ReportRunDto,
} from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { AppDbService } from '../src/app-db/app-db.service';
import { UserRepository } from '../src/app-db/app.repositories';
import { PasswordService } from '../src/auth/password.service';
import { guardStop } from '../src/common/stop-guard';
import { Fixture, createFixture } from './db-fixture';
import { lineProxy, type LineProxy } from './tcp-proxy';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const PASSWORD = 'Line-Loss-Pass-4d1f';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => Promise<boolean>, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out');
    await sleep(500);
  }
}

describe('the database line breaks under a running API', () => {
  let fixture: Fixture;
  let line: LineProxy;
  let app: NestFastifyApplication;
  let db: Client;
  let cookie: string;
  let closed = false;

  const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}),
        [CSRF_HEADER]: CSRF_VALUE,
      },
      ...(payload ? { payload } : {}),
    });
    return { status: res.statusCode, headers: res.headers, body: res.body };
  };
  const login = async () => {
    cookie = '';
    const res = await call('POST', '/auth/login', { username: 'u-line', password: PASSWORD });
    if (res.status >= 400) return res.status;
    const set = ([] as string[]).concat(res.headers['set-cookie'] as string[]);
    cookie = set
      .find((c) => c.startsWith(`${SESSION_COOKIE}=`))!
      .split(';')[0]
      .slice(SESSION_COOKIE.length + 1);
    return res.status;
  };
  const report = () =>
    call('POST', '/reports/runs', {
      params: {
        template: 'energy_usage',
        sources: [{ kind: 'device', id: 'mtr-10' }],
        period: 'custom',
        from: '2026-11-10T00:00:00+05:00',
        to: '2026-11-11T00:00:00+05:00',
        rollup: 'day',
      },
      format: 'csv',
    });
  /** Many things at once, most of them writing, so the line breaks in the middle of some. */
  const load = () =>
    Promise.all(
      [
        report(),
        call('GET', '/alarms'),
        call('GET', '/energy-guard/held'),
        call('POST', '/auth/login', { username: 'u-line', password: PASSWORD }),
        app.get(AppDbService).transaction(async (tx) => {
          await tx.query('SELECT 1');
          await sleep(100);
          await tx.query('SELECT 2');
        }),
      ].map((p) => (p as Promise<unknown>).catch((e: Error) => e)),
    );

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    line = await lineProxy(fixture.dsn);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    app = await createApp(
      {
        databaseUrl: line.dsn,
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
    await app.get(UserRepository).create({
      username: 'u-line',
      displayName: 'Line',
      role: 'admin',
      passwordHash: await app.get(PasswordService).hash(PASSWORD),
    });
    // a report needs a site with a meter in its tree
    await login();
    const node = (id: string, parentId: string | null, kind: string, extra: object = {}) => ({
      id,
      parentId,
      kind,
      name: id,
      ...extra,
    });
    const tree = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: {
        cookie: `${SESSION_COOKIE}=${cookie}`,
        [CSRF_HEADER]: CSRF_VALUE,
        'if-match': '0',
        'content-type': 'application/json',
      },
      payload: JSON.stringify({
        siteId: 's1',
        nodes: [
          node('plant', null, 'site'),
          node('utility', 'plant', 'supply'),
          node('tx-1', 'utility', 'transformer'),
          node('area-a', 'tx-1', 'area'),
          node('m-10', 'area-a', 'meter', { deviceId: 'mtr-10' }),
        ],
      }),
    });
    expect(tree.statusCode).toBe(200);
  });

  afterAll(async () => {
    if (!closed) await app?.close();
    await line?.close();
    await db?.end();
    await fixture?.drop();
  });

  it('cut and restored several times: the API stays up and everything goes on', async () => {
    expect(await login()).toBeLessThan(300);
    for (const after of [0, 20, 60, 150]) {
      const running = load();
      await sleep(after);
      line.set('cut');
      await running;
      expect((await call('GET', '/alarms')).status).toBeGreaterThanOrEqual(500);
      line.set('up');
      await load();
    }
    line.set('cut');
    expect(await login()).toBeGreaterThanOrEqual(500);

    // a reading is held while the API cannot see the database
    await db.query(`UPDATE energy_guard_setting SET effective_from = now() - interval '1 day'`);
    await db.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ('jump', 's1', 'jump', 'generic', 20, 'tcp1', true)`,
    );
    const tag = (
      await db.query<{ id: number }>(
        `INSERT INTO tag (device_id, key, unit, is_counter, meta) VALUES ('jump', 'e_import', 'Wh', true, '{}')
         RETURNING id`,
      )
    ).rows[0].id;
    const start = Date.now() - 6 * 3_600_000;
    for (const [i, v] of [1000, 2000, 900_000, 901_000].entries()) {
      await db.query(
        'INSERT INTO counter_reading (time, tag_id, value, quality) VALUES ($1, $2, $3, 0)',
        [new Date(start + i * 60_000), tag, v],
      );
    }
    await db.query('SELECT ems_compute_energy_tag($1, $2::timestamptz, now())', [
      tag,
      new Date(start - 60_000),
    ]);

    line.set('up');
    // sign-in
    expect(await login()).toBeLessThan(300);
    // held readings
    const held = await call('GET', '/energy-guard/held?deviceId=jump');
    expect(held.status).toBe(200);
    expect((JSON.parse(held.body) as { items: unknown[] }).items).toHaveLength(1);
    // reports
    let run = '';
    await until(async () => {
      const res = await report();
      if (res.status >= 300) return false; // the runs cut off above still fill the queue
      run = (JSON.parse(res.body) as { id: string }).id;
      return true;
    }, 30_000);
    await until(async () => {
      const r = JSON.parse((await call('GET', `/reports/runs/${run}`)).body) as ReportRunDto;
      expect(r.error ?? null).toBeNull();
      return r.status === 'done';
    }, 30_000);
    // alarms: the engine raises the alarm for the held reading by itself
    await until(async () => {
      const res = await call('GET', '/alarms');
      expect(res.status).toBe(200);
      return (JSON.parse(res.body) as { items: { ruleName: string }[] }).items.some((a) =>
        a.ruleName.startsWith(ENERGY_HELD_TEXT),
      );
    }, 75_000);
  }, 180_000);

  it('gone silent: a stop is over within a few seconds', async () => {
    line.set('silent');
    const started = Date.now();
    let exit: () => void = () => undefined;
    const exited = new Promise<void>((r) => (exit = r));
    void guardStop(line.dsn, exit);
    const closing = app.close().then(() => (closed = true));
    await Promise.race([exited, closing]);
    expect(Date.now() - started).toBeLessThan(8000);
    await closing; // the real process has ended by now; here the statements give up by themselves
  }, 90_000);

  it('no free connection on the server: a stop waits for the save that is running', async () => {
    line.set('up');
    const second = await createApp(
      {
        databaseUrl: line.dsn,
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'on',
        liveUrl: undefined,
      },
      false,
    );
    await second.init();
    await second.getHttpAdapter().getInstance().ready();
    // the save waits for a lock that another session holds for 5 s
    await db.query('CREATE TABLE stop_save (n int)');
    await db.query('BEGIN');
    await db.query('LOCK TABLE stop_save');
    const save = second.get(AppDbService).transaction(async (tx) => {
      await tx.query('INSERT INTO public.stop_save VALUES (1)');
    });
    const outcome = save.then(
      () => 'stored',
      (e: Error) => e.message,
    );
    await sleep(300);
    line.set('full');
    const release = setTimeout(() => void db.query('COMMIT'), 5000);
    const exit = jest.fn();
    await Promise.all([guardStop(line.dsn, exit), second.close()]);
    clearTimeout(release);
    expect(exit).not.toHaveBeenCalled(); // the process would have ended with the save unfinished
    expect(await outcome).toBe('stored');
    expect((await db.query('SELECT n FROM stop_save')).rowCount).toBe(1);
  }, 90_000);
});
