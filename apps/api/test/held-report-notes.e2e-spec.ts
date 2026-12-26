import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE, type ReportModel } from '@qtech-ems/contracts';
import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { UserRepository } from '../src/app-db/app.repositories';
import { PasswordService } from '../src/auth/password.service';
import { HELD_NOTE_FAILED } from '../src/energy-guard/held-report-note';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const PW = 'Correct-Horse-Battery-1';
const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
const MINUTE = 60_000;

const node = (
  id: string,
  parentId: string | null,
  kind: string,
  name: string,
  extra: Record<string, unknown> = {},
) => ({ id, parentId, kind, name, ...extra });
/** A main meter with a feeder below it, an area of its own, and an area with no held reading. */
const TREE = [
  node('plant', null, 'site', 'Plant'),
  node('utility', 'plant', 'supply', 'Utility'),
  node('tx', 'utility', 'transformer', 'Transformer'),
  node('main', 'tx', 'meter', 'Main', { deviceId: 'd-main', isTotal: true }),
  node('feed', 'tx', 'meter', 'Feeder', { deviceId: 'd-feed' }),
  node('quiet', 'tx', 'meter', 'Quiet', { deviceId: 'd-quiet' }),
  node('gone', 'tx', 'meter', 'Gone', { deviceId: 'd-gone' }),
];

/**
 * Meters have no Max kW, so the limit is the 5000 kW fallback x 1.5: 125 kWh in one minute. The counters are in Wh,
 * one reading a minute, ending 3 hours back.
 */
describe('held readings in reports (C-1)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let db: Client;
  let token = '';
  const tags: Record<string, number> = {};
  const t0 = Math.floor((Date.now() - 3 * 60 * MINUTE) / MINUTE) * MINUTE;
  const at = (minute: number) => new Date(t0 + minute * MINUTE).toISOString();
  const SPIKE = [1000, 2000, 500_000, 501_000, 502_000];

  const call = (method: string, url: string, body?: unknown) =>
    app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      headers: { ...CSRF, cookie: `${SESSION_COOKIE}=${token}` },
      ...(body !== undefined ? { payload: body as object } : {}),
    });

  async function meter(id: string, name: string, keys: string[], values: number[]): Promise<void> {
    await db.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ($1, 's1', $2, 'generic', 20, 'tcp1', true)`,
      [id, name],
    );
    for (const key of keys) {
      const r = await db.query<{ id: number }>(
        `INSERT INTO tag (device_id, key, unit, is_counter, meta) VALUES ($1, $2, $3, true, '{}')
         RETURNING id`,
        [id, key, key === 'e_react_del' ? 'VARh' : 'Wh'],
      );
      tags[`${id}.${key}`] = r.rows[0]!.id;
      for (const [i, v] of values.entries()) {
        await db.query(
          'INSERT INTO counter_reading (time, tag_id, value, quality) VALUES ($1, $2, $3, 0)',
          [at(i), r.rows[0]!.id, v],
        );
      }
      await db.query('SELECT ems_compute_energy_tag($1, $2::timestamptz, now())', [
        r.rows[0]!.id,
        at(-1),
      ]);
    }
  }

  const preview = async (
    template: string,
    sources: string[] = [],
    over: Record<string, unknown> = {},
  ): Promise<ReportModel> => {
    const r = await call('POST', '/reports/preview', {
      template,
      period: 'last_7d',
      rollup: 'day',
      sources: sources.map((id) => ({ kind: 'node', id })),
      ...over,
    });
    expect(r.statusCode).toBe(200);
    return r.json() as ReportModel;
  };
  const runFile = async (): Promise<string[]> => {
    const run = await call('POST', '/reports/runs', {
      params: { template: 'energy_usage', period: 'last_7d' },
      format: 'xlsx',
    });
    expect(run.statusCode).toBeLessThan(300);
    let status = '';
    for (let i = 0; i < 200 && !['done', 'failed'].includes(status); i++) {
      await new Promise((r) => setTimeout(r, 100));
      status = (await call('GET', `/reports/runs/${run.json().id}`)).json().status;
    }
    expect(status).toBe('done');
    const file = await call('GET', `/reports/runs/${run.json().id}/file`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file.rawPayload as unknown as ArrayBuffer);
    const cells: string[] = [];
    wb.getWorksheet('Notes')!.eachRow((row) => cells.push(String(row.getCell(1).value)));
    return cells;
  };
  const heldLines = (m: { notes: string[] }) => m.notes.filter((n) => /held/.test(n));
  const reportNotes = async (deviceIds: string, from: string, to: string) =>
    (
      await call('GET', `/energy-guard/report-notes?deviceIds=${deviceIds}&from=${from}&to=${to}`)
    ).json().notes as string[];

  const one = (name: string) =>
    `1 reading was held for review when this report was made (${name}). It is not counted.`;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    await db.query(
      `SELECT alter_job(job_id, next_start => now() + interval '1 day')
         FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    await db.query(`UPDATE energy_guard_setting SET effective_from = now() - interval '1 day'`);
    await meter('d-main', 'Main', ['e_act_del', 'e_react_del'], SPIKE);
    // the report and its note call it what the plant tree calls it, not what the device list does
    await meter('d-feed', 'PM5500 no 2', ['e_act_del'], SPIKE);
    await meter('d-quiet', 'Quiet', ['e_act_del'], [1000, 2000, 3000, 4000, 5000]);
    await meter('d-gone', 'Gone', ['e_act_del'], SPIKE);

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
    await app.get(UserRepository).create({
      username: 'u-admin',
      displayName: 'admin',
      role: 'admin',
      passwordHash: await app.get(PasswordService).hash(PW),
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: CSRF,
      payload: { username: 'u-admin', password: PW },
    });
    const cookie = ([] as string[])
      .concat(res.headers['set-cookie'] as string[])
      .find((x) => x?.startsWith(`${SESSION_COOKIE}=`));
    token = cookie!.split(';')[0]!.slice(SESSION_COOKIE.length + 1);
    await call('GET', '/hierarchy?siteId=s1');
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: { ...CSRF, 'if-match': '0', cookie: `${SESSION_COOKIE}=${token}` },
      payload: { siteId: 's1', nodes: TREE },
    });
    expect(put.statusCode).toBe(200);
  });

  afterAll(async () => {
    await app?.close();
    await db?.end();
    await fixture?.drop();
  });

  it('counts the meters and counters the figures of each report are made from', async () => {
    // the site total is the main meter: a held feeder changes no figure of it
    expect(heldLines(await preview('energy_usage'))).toEqual([one('Main')]);
    expect(heldLines(await preview('co2'))).toEqual([one('Main')]);
    // power factor reads kWh and kvarh: two held readings on the main meter
    expect(heldLines(await preview('power_factor'))).toEqual([
      '2 readings were held for review when this report was made (Main). They are not counted.',
    ]);
    expect(heldLines(await preview('energy_usage', ['feed', 'quiet']))).toEqual([one('Feeder')]);
    // ticked with the main meter, the feeder is inside it
    expect(heldLines(await preview('energy_usage', ['feed', 'main']))).toEqual([one('Main')]);
    for (const t of ['energy_usage', 'co2', 'power_factor'])
      expect(heldLines(await preview(t, ['quiet']))).toEqual([]);
    // no energy in these
    for (const t of ['demand_mdi', 'data_health', 'alarm_summary'])
      expect(heldLines(await preview(t))).toEqual([]);
  });

  it('leaves a meter without a kvarh counter out of the power factor note, as of the figures', async () => {
    expect(heldLines(await preview('power_factor', ['feed']))).toEqual([]);
    expect(heldLines(await preview('energy_usage', ['feed']))).toEqual([one('Feeder')]);
  });

  it('cuts the period to the minute a reading belongs to', async () => {
    // a jump whose later reading is 5 seconds into minute 10 belongs to the minute that ends there
    await db.query(
      `INSERT INTO energy_held (tag_id, prev_time, cur_time, prev_value, cur_value, delta, span_minutes, status,
                                jump_kwh, limit_kw, tolerance, limit_source)
       VALUES ($1, $2::timestamptz - interval '55 seconds', $2::timestamptz + interval '5 seconds',
               5000, 900000, 895000, 1, 0, 895, 5000, 1.5, 'default')`,
      [tags['d-quiet.e_act_del'], at(10)],
    );
    expect(await reportNotes('d-quiet', at(0), at(10))).toEqual([one('Quiet')]);
    expect(await reportNotes('d-quiet', at(10), at(20))).toEqual([]);
    await db.query('DELETE FROM energy_held WHERE tag_id = $1', [tags['d-quiet.e_act_del']]);
  });

  it('counts a decision still queued for the recount, never a meter replacement', async () => {
    const tag = tags['d-quiet.e_act_del'];
    // decisions are a record that cannot be changed or deleted: one jump of its own for each
    const decide = (decision: string, minute: number) =>
      db.query(
        `INSERT INTO energy_guard_review (tag_id, device_id, decision, prev_time, prev_value, cur_time, cur_value,
                                          jump_kwh, limit_kw, tolerance, reviewed_by, note)
         VALUES ($1, 'd-quiet', $2, $3, 3000, $4, 900000, 897, 5000, 1.5, 'u', 'n')`,
        [tag, decision, at(minute), at(minute + 1)],
      );
    const queue = (minute: number) =>
      db.query(
        `INSERT INTO ems_late_range (kind, tag_id, t_from, t_to) VALUES ('counter', $1, $2, $3)`,
        [tag, at(minute), at(minute + 1)],
      );
    const waiting = [
      '1 decision on a held reading was not in the totals yet when this report was made.',
    ];
    await decide('accept', 20);
    // no held row: without the queue the recount has run
    expect(await reportNotes('d-quiet', at(15), at(30))).toEqual([]);
    // a recount queued for another meter, over the same time, says nothing about this decision
    const other = tags['d-feed.e_act_del'];
    await db.query(
      `INSERT INTO ems_late_range (kind, tag_id, t_from, t_to) VALUES ('counter', $1, $2, $3)`,
      [other, at(20), at(21)],
    );
    expect(await reportNotes('d-quiet', at(15), at(30))).toEqual([]);
    await db.query('DELETE FROM ems_late_range WHERE tag_id = $1', [other]);
    await queue(20);
    expect(await reportNotes('d-quiet', at(15), at(30))).toEqual(waiting);
    await decide('meter_replaced', 40);
    await queue(40);
    expect(await reportNotes('d-quiet', at(35), at(50))).toEqual([]);
    await db.query('DELETE FROM ems_late_range WHERE tag_id = $1', [tag]);
  });

  it('counts a retired meter without a date when a report reads it', async () => {
    await db.query(`UPDATE device SET enabled = false WHERE id = 'd-gone'`);
    expect(await reportNotes('d-gone', at(-60), at(120))).toEqual([one('Gone')]);
    await db.query(`UPDATE device SET enabled = true WHERE id = 'd-gone'`);
  });

  it('counts only a jump that touches the period', async () => {
    // the jump runs from minute 1 to minute 2
    expect(await reportNotes('d-main', at(-60), at(1))).toEqual([]);
    expect(await reportNotes('d-main', at(2), at(60))).toEqual([]);
    expect(await reportNotes('d-main', at(-60), at(2))).toEqual([one('Main')]);
    expect(await reportNotes('d-main', at(1), at(60))).toEqual([one('Main')]);
    expect(await reportNotes('d-main,d-feed', at(-60), at(60))).toEqual([
      '2 readings were held for review when this report was made (Feeder, Main). They are not counted.',
    ]);
    const yesterday = await preview('energy_usage', [], {
      period: 'custom',
      from: new Date(t0 - 72 * 60 * MINUTE).toISOString().replace('Z', '+00:00'),
      to: new Date(t0 - 48 * 60 * MINUTE).toISOString().replace('Z', '+00:00'),
    });
    expect(heldLines(yesterday)).toEqual([]);
  });

  it('a retired meter counts up to its retirement only', async () => {
    await db.query(`UPDATE device SET enabled = false WHERE id = 'd-gone'`);
    const retiredAt = (t: string | null) =>
      db.query(
        `INSERT INTO app.device_retirement (device_id, retired_at, set_by) VALUES ('d-gone', $1, 't')
         ON CONFLICT (device_id) DO UPDATE SET retired_at = $1`,
        [t],
      );
    await retiredAt(at(60));
    expect(await reportNotes('d-gone', at(-60), at(120))).toEqual([one('Gone')]);
    // retired before the jump, or before the period: its energy would not be counted either way
    await retiredAt(at(1));
    expect(await reportNotes('d-gone', at(-60), at(120))).toEqual([]);
    await retiredAt(at(30));
    expect(await reportNotes('d-gone', at(30), at(120))).toEqual([]);
    await db.query(`UPDATE device SET enabled = true WHERE id = 'd-gone'`);
    await db.query(`DELETE FROM app.device_retirement WHERE device_id = 'd-gone'`);
  });

  it('puts the line in the Excel file of a run', async () => {
    expect(await runFile()).toContain(one('Main'));
  });

  it('gives the report with "Could not check" when the held readings are locked', async () => {
    const lock = new Client({ connectionString: fixture.dsn });
    await lock.connect();
    try {
      await lock.query('BEGIN');
      await lock.query('LOCK TABLE energy_held IN ACCESS EXCLUSIVE MODE');
      for (const t of ['energy_usage', 'co2', 'power_factor']) {
        const started = Date.now();
        const m = await preview(t);
        expect(m.notes[0]).toBe(HELD_NOTE_FAILED);
        expect(Date.now() - started).toBeLessThan(8000);
      }
      expect(await runFile()).toContain(HELD_NOTE_FAILED);
    } finally {
      await lock.query('ROLLBACK');
      await lock.end();
    }
    expect(heldLines(await preview('co2'))).toEqual([one('Main')]);
  }, 60_000);

  it('the lines for the report on screen answer "Could not check" and leave other requests working', async () => {
    const lock = new Client({ connectionString: fixture.dsn });
    await lock.connect();
    const url = `/energy-guard/report-notes?deviceIds=d-main&from=${at(-60)}&to=${at(60)}`;
    try {
      await lock.query('BEGIN');
      await lock.query('LOCK TABLE energy_held IN ACCESS EXCLUSIVE MODE');
      const two = [call('GET', url), call('GET', url)].map((r) => Promise.resolve(r));
      await new Promise((r) => setTimeout(r, 200));
      // the sign-in check and the list each need one of the same few connections
      expect((await call('GET', '/devices')).statusCode).toBe(200);
      for (const r of await Promise.all(two)) {
        expect(r.statusCode).toBe(200);
        expect(r.json()).toEqual({ notes: [HELD_NOTE_FAILED] });
      }
    } finally {
      await lock.query('ROLLBACK');
      await lock.end();
    }
    expect(await reportNotes('d-main', at(-60), at(60))).toEqual([one('Main')]);
  }, 60_000);

  it('the list of held readings gives up in time and leaves other requests working', async () => {
    const lock = new Client({ connectionString: fixture.dsn });
    await lock.connect();
    const url = '/energy-guard/held?status=open&pageSize=1';
    try {
      await lock.query('BEGIN');
      await lock.query('LOCK TABLE energy_held IN ACCESS EXCLUSIVE MODE');
      const two = [call('GET', url), call('GET', url)].map((r) => Promise.resolve(r));
      await new Promise((r) => setTimeout(r, 200));
      expect((await call('GET', '/devices')).statusCode).toBe(200);
      for (const r of await Promise.all(two)) {
        expect(r.statusCode).toBe(503);
        expect(r.json().message).toBe('Could not check for held energy readings.');
      }
    } finally {
      await lock.query('ROLLBACK');
      await lock.end();
    }
    expect((await call('GET', url)).statusCode).toBe(200);
  }, 60_000);

  it.each(['/energy-guard/reviews?pageSize=1', '/energy-guard/held?status=reviewed&pageSize=1'])(
    'the decisions (%s) give up in time too',
    async (url) => {
      const lock = new Client({ connectionString: fixture.dsn });
      await lock.connect();
      try {
        await lock.query('BEGIN');
        await lock.query('LOCK TABLE energy_held IN ACCESS EXCLUSIVE MODE');
        const two = [call('GET', url), call('GET', url)].map((r) => Promise.resolve(r));
        await new Promise((r) => setTimeout(r, 200));
        expect((await call('GET', '/devices')).statusCode).toBe(200);
        for (const r of await Promise.all(two)) {
          expect(r.statusCode).toBe(503);
          expect(r.json().message).toBe('Could not check for held energy readings.');
        }
      } finally {
        await lock.query('ROLLBACK');
        await lock.end();
      }
      expect((await call('GET', url)).statusCode).toBe(200);
    },
    60_000,
  );

  it('another failure of the lines for the screen is an error, not "Could not check"', async () => {
    await db.query('ALTER TABLE ems_late_range RENAME TO ems_late_range_away');
    try {
      const r = await call(
        'GET',
        `/energy-guard/report-notes?deviceIds=d-main&from=${at(-60)}&to=${at(60)}`,
      );
      expect(r.statusCode).toBe(500);
    } finally {
      await db.query('ALTER TABLE ems_late_range_away RENAME TO ems_late_range');
    }
  });

  it('says a decision is not in the totals yet, until the recount has run', async () => {
    const items = (await call('GET', '/energy-guard/held?deviceId=d-feed')).json().items;
    expect(items).toHaveLength(1);
    const r = await call('POST', `/energy-guard/held/${items[0].id}/review`, {
      decision: 'accept',
      note: 'real',
      previousValue: items[0].previous.value,
      currentValue: items[0].current.value,
    });
    expect(r.statusCode).toBe(200);
    const waiting = [
      '1 decision on a held reading was not in the totals yet when this report was made.',
    ];
    expect(await reportNotes('d-feed', at(-60), at(60))).toEqual(waiting);
    await db.query(`CALL ems_late_data_job(0, '{}'::jsonb)`);
    expect(await reportNotes('d-feed', at(-60), at(60))).toEqual([]);
  });

  it('takes four meters in one call', async () => {
    const r = await call(
      'GET',
      `/energy-guard/report-notes?deviceIds=d-main,d-feed,d-quiet,d-gone&from=${at(-60)}&to=${at(60)}`,
    );
    expect(r.statusCode).toBe(200);
    expect(r.json().notes).not.toEqual([]);
  });

  it('refuses a bad query', async () => {
    for (const q of [
      '',
      'deviceIds=d-main',
      `deviceIds=d-main&from=${at(2)}&to=${at(1)}`,
      `from=${at(1)}&to=${at(2)}`,
    ])
      expect((await call('GET', `/energy-guard/report-notes?${q}`)).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/v1/energy-guard/report-notes' })).statusCode).toBe(401);
  });
});
