import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { AuditRepository } from '../src/app-db/app.repositories';
import { TariffChangeService } from '../src/cost/tariff-change.service';
import { Fixture, createFixture } from './db-fixture';
import { saveVersion, type Send } from './tariff-save';

/**
 * The tariff change preview and confirmation (F-6, answers 145, 150) against PostgreSQL. One site meter delivers 60 kWh
 * in every hour of the 10th of each month from October 2025 to November 2026, except March 2026. The clock is pinned
 * to 2026-12-15. Rates A: off-peak 10, peak 20 (18:00-22:00), fixed 3,000 a month. Rates B: off-peak 12, peak 30
 * (17:00-21:00), fixed 6,000. By hand, one day of data:
 *   A: 4 x 60 x 20 + 20 x 60 x 10 = 16,800 of energy; a month with that day: 19,800
 *   B: 4 x 60 x 30 + 20 x 60 x 12 = 21,600 of energy; a month with that day: 27,600
 */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const A = {
  schemaVersion: 1,
  currency: 'PKR',
  peakWindows: [{ startHour: 18, endHour: 22 }],
  peakRatePerKwh: 20,
  offPeakRatePerKwh: 10,
  mdiRatePerKw: null,
  fixedChargePerMonth: 3000,
};
const B = {
  ...A,
  peakWindows: [{ startHour: 17, endHour: 21 }],
  peakRatePerKwh: 30,
  offPeakRatePerKwh: 12,
  fixedChargePerMonth: 6000,
};
/** Ten months of 2026 with data, plus three of 2025. */
const DATA_MONTHS = [
  '2025-10',
  '2025-11',
  '2025-12',
  '2026-01',
  '2026-02',
  '2026-04',
  '2026-05',
  '2026-06',
  '2026-07',
  '2026-08',
  '2026-09',
  '2026-10',
  '2026-11',
];
/** October 2025 to December 2026, the month running at the pinned clock. */
const ALL_MONTHS = [...DATA_MONTHS.slice(0, 5), '2026-03', ...DATA_MONTHS.slice(5), '2026-12'];

type Month = {
  month: string;
  soFar: boolean;
  incomplete: boolean;
  old: Record<string, number | null>;
  new: Record<string, number | null>;
};

describe('tariff change preview e2e (PostgreSQL)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

  const sql = async (run: (c: Client) => Promise<unknown>) => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await run(c);
    } finally {
      await c.end();
    }
  };
  /**
   * A full day of 1 kWh a minute on the given site day, and the energy of it. `n` is its place among the seeded days:
   * the counter continues where the day before it stopped, so nothing is consumed between the days.
   */
  const seedDay = (day: string, n: number) =>
    sql(async (c) => {
      const counterStart = 1_000_000 + n * 1_440_000;
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT ($1::timestamp AT TIME ZONE 'Asia/Karachi') + i * INTERVAL '1 minute', t.id, $2::bigint + 1000 * i, 0
           FROM generate_series(0, 1440) AS i
           CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'p-main') t`,
        [day, counterStart],
      );
      await c.query(
        `SELECT ems_compute_energy(($1::timestamp AT TIME ZONE 'Asia/Karachi') - INTERVAL '1 day',
                                   ($1::timestamp AT TIME ZONE 'Asia/Karachi') + INTERVAL '2 days')`,
        [day],
      );
    });
  const refresh = () =>
    sql(async (c) => {
      for (const cagg of ['energy_1h', 'energy_1d']) {
        await c.query(
          `CALL refresh_continuous_aggregate('${cagg}', '2025-09-01T00:00:00Z'::timestamptz, '2026-12-20T00:00:00Z'::timestamptz)`,
        );
      }
    });

  const send: Send = async (method, url, body) => {
    const res = await app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      headers: {
        [CSRF_HEADER]: CSRF_VALUE,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  };
  const del = async (url: string) => {
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1${url}`,
      headers: { [CSRF_HEADER]: CSRF_VALUE },
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  };
  const preview = async (body: Record<string, unknown>) => {
    const r = await send('POST', '/cost/tariff/versions/preview', body);
    expect(r.status).toBe(200);
    return r.body as {
      confirmRequired: boolean;
      confirm: string | null;
      asOf: string;
      months: Month[];
      noCostAfter: boolean;
    };
  };
  const versions = async () => (await send('GET', '/cost/tariff/versions')).body;
  const month = (months: Month[], m: string) => months.find((x) => x.month === m)!;

  beforeAll(async () => {
    jest.useFakeTimers({
      now: Date.parse('2026-12-15T12:30:00+05:00'),
      advanceTimers: true,
      doNotFake: [
        'nextTick',
        'setImmediate',
        'setTimeout',
        'setInterval',
        'clearTimeout',
        'clearInterval',
        'queueMicrotask',
      ],
    });
    fixture = await createFixture(adminDsn);
    await sql(async (c) => {
      await c.query(
        `SELECT alter_job(job_id, scheduled => false)
           FROM timescaledb_information.jobs WHERE job_id >= 1000`,
      );
      await c.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ('p-main', 's1', 'Preview main', 'generic', 71, 'tcp1', true)`,
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ('p-main', 'e_act_del', 'Wh', true)`,
      );
    });
    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'off',
      liveUrl: undefined,
      weatherEnabled: false,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: { [CSRF_HEADER]: CSRF_VALUE, 'content-type': 'application/json', 'if-match': '0' },
      payload: JSON.stringify({
        siteId: 's1',
        nodes: [
          { id: 'plant', parentId: null, kind: 'site', name: 'Plant' },
          {
            id: 'main',
            parentId: 'plant',
            kind: 'meter',
            name: 'Main',
            deviceId: 'p-main',
            isTotal: true,
          },
        ],
      }),
    });
    expect(put.statusCode).toBe(200);
  });

  afterAll(async () => {
    jest.useRealTimers();
    await app?.close();
    await fixture?.drop();
  });

  it('a site with no data needs no confirmation for its first rates', async () => {
    const p = await preview({ action: 'create', tariff: A });
    expect(p).toMatchObject({ confirmRequired: false, confirm: null, months: [] });
  });

  it('first rates on a site with data: 409 without confirmation, with every month and no invented zero', async () => {
    for (let i = 0; i < DATA_MONTHS.length; i++) {
      await seedDay(`${DATA_MONTHS[i]}-10 00:00`, i);
    }
    await refresh();
    const refused = await send('POST', '/cost/tariff/versions', { tariff: A });
    expect(refused.status).toBe(409);
    expect(refused.body.message).toMatch(/changes the cost of past months/);
    const months: Month[] = refused.body.details.months;
    expect(months.map((m) => m.month)).toEqual(ALL_MONTHS);
    expect(month(months, '2025-10').old.total).toBeNull();
    expect(month(months, '2025-10').new).toEqual({
      energy: 16800,
      mdi: null,
      fixed: 3000,
      total: 19800,
    });
    // one day of data in a month, and none at all in March: incomplete, with no energy figure rather than 0
    expect(month(months, '2025-10').incomplete).toBe(true);
    expect(month(months, '2026-03')).toMatchObject({ incomplete: true, new: { energy: null } });
    expect(month(months, '2026-12')).toMatchObject({ soFar: true, incomplete: true });
    expect((await versions()).versions).toEqual([]);
    const ok = await send('POST', '/cost/tariff/versions', {
      tariff: A,
      confirm: refused.body.details.confirm,
    });
    expect(ok.status).toBe(201);
  });

  it('a change in the past over 14 months reprices each month by hand', async () => {
    const first = (await versions()).versions[0].id;
    const p = await preview({ action: 'update', id: first, tariff: B });
    expect(p.confirmRequired).toBe(true);
    expect(p.months.map((m) => m.month)).toEqual(ALL_MONTHS);
    for (const m of DATA_MONTHS) {
      expect([month(p.months, m).old.total, month(p.months, m).new.total]).toEqual([19800, 27600]);
    }
    // March has no readings: only the fixed charge is known
    expect(month(p.months, '2026-03').new).toEqual({
      energy: null,
      mdi: null,
      fixed: 6000,
      total: 6000,
    });
  });

  it('a rate change in the middle of a month: hand sum with the fixed charge split by days', async () => {
    await seedDay('2026-11-20 00:00', DATA_MONTHS.length);
    await refresh();
    const p = await preview({ action: 'create', effectiveFrom: '2026-11-16', tariff: B });
    expect(p.months.map((m) => m.month)).toEqual(['2026-11', '2026-12']);
    // 10th under A, 20th under B; November has 30 days, 15 under each: 1,500 + 3,000 of fixed charge
    expect(month(p.months, '2026-11').old).toEqual({
      energy: 33600,
      mdi: null,
      fixed: 3000,
      total: 36600,
    });
    expect(month(p.months, '2026-11').new).toEqual({
      energy: 38400,
      mdi: null,
      fixed: 4500,
      total: 42900,
    });
  });

  it('a start exactly at a month limit or at 06:00 leaves the month before alone', async () => {
    const months = async (effectiveFrom: string) =>
      (await preview({ action: 'create', effectiveFrom, tariff: B })).months.map((m) => m.month);
    expect(await months('2026-11-01')).toEqual(['2026-11', '2026-12']);
    expect(await months('2026-11-01T06:00:00+05:00')).toEqual(['2026-11', '2026-12']);
    expect(await months('2026-10-31T23:00:00+05:00')).toEqual(['2026-10', '2026-11', '2026-12']);
  });

  it('peak hours on both sides of midnight are priced as peak hours', async () => {
    const night = (peakWindows: unknown) =>
      preview({ action: 'create', effectiveFrom: '2026-10-01', tariff: { ...B, peakWindows } });
    const late = await night([{ startHour: 22, endHour: 24 }]);
    // 2 x 60 x 30 + 22 x 60 x 12
    expect(month(late.months, '2026-10').new.energy).toBe(19440);
    const both = await night([
      { startHour: 22, endHour: 24 },
      { startHour: 0, endHour: 2 },
    ]);
    expect(month(both.months, '2026-10').new.energy).toBe(21600);
  });

  it('a start in the future changes no past month and needs no confirmation', async () => {
    const p = await preview({ action: 'create', effectiveFrom: '2027-01-01', tariff: B });
    expect(p).toMatchObject({ confirmRequired: false, confirm: null, months: [] });
  });

  it('a confirmation is good only for the change and the readings it was shown for', async () => {
    const change = { effectiveFrom: '2026-11-16', tariff: B };
    const p = await preview({ action: 'create', ...change });
    // another change with the same token
    const other = await send('POST', '/cost/tariff/versions', {
      ...change,
      effectiveFrom: '2026-10-16',
      confirm: p.confirm,
    });
    expect(other.status).toBe(409);
    expect(other.body.message).toMatch(/figures changed/);
    // late readings for November arrive between the preview and the save
    await seedDay('2026-11-25 00:00', DATA_MONTHS.length + 1);
    await refresh();
    const stale = await send('POST', '/cost/tariff/versions', { ...change, confirm: p.confirm });
    expect(stale.status).toBe(409);
    expect(stale.body.message).toMatch(/figures changed/);
    expect(month(stale.body.details.months, '2026-11').old.energy).toBe(50400);
    expect((await versions()).versions).toHaveLength(1);
  });

  it('a large site is worked out in stages, with the same figures, and the save goes through', async () => {
    const change = { action: 'create', effectiveFrom: '2025-10-01', tariff: B };
    const whole = await preview(change);
    const service = app.get(TariffChangeService);
    const stageMs = service.stageMs;
    // another peak rate, so nothing is kept from the preview above
    const other = { ...change, tariff: { ...B, peakRatePerKwh: 31 } };
    service.stageMs = 0;
    try {
      const seen: number[] = [];
      let p = await preview(other);
      while ((p as { pending?: { done: number; total: number } }).pending) {
        expect(p).toMatchObject({ confirm: null, months: [] });
        seen.push((p as unknown as { pending: { done: number } }).pending.done);
        p = await preview(other);
      }
      expect(seen).toEqual([2, 4, 6, 8, 10, 12, 14]);
      expect(p.months.map((m) => m.month)).toEqual(whole.months.map((m) => m.month));
      expect(p.confirm).not.toBeNull();
    } finally {
      service.stageMs = stageMs;
    }
    expect((await versions()).versions).toHaveLength(1);
  });

  it('a change of the meter tree after a preview is seen: nothing kept is reused', async () => {
    const change = { effectiveFrom: '2026-10-16', tariff: { ...B, peakRatePerKwh: 33 } };
    const before = await preview({ action: 'create', ...change });
    const tree = async (nodes: unknown[]) => {
      const now = await send('GET', '/hierarchy?siteId=s1');
      const res = await app.inject({
        method: 'PUT',
        url: '/api/v1/hierarchy',
        headers: {
          [CSRF_HEADER]: CSRF_VALUE,
          'content-type': 'application/json',
          'if-match': String(now.body.revision),
        },
        payload: JSON.stringify({ siteId: 's1', nodes }),
      });
      expect(res.statusCode).toBe(200);
    };
    const full = (await send('GET', '/hierarchy?siteId=s1')).body.nodes as unknown[];
    await tree(full.slice(0, 1));
    try {
      const after = await preview({ action: 'create', ...change });
      expect(month(after.months, '2026-11').new.energy).toBeNull();
      const stale = await send('POST', '/cost/tariff/versions', {
        ...change,
        confirm: before.confirm,
      });
      expect(stale.status).toBe(409);
    } finally {
      await tree(full);
    }
  });

  it('two administrators at once: one saves, the other gets 409 in plain words and can check again', async () => {
    const { revision } = await versions();
    const save = async (effectiveFrom: string) => {
      const change = { effectiveFrom, tariff: B };
      const p = await preview({ action: 'create', ...change, revision });
      return () =>
        send('POST', '/cost/tariff/versions', { ...change, revision, confirm: p.confirm });
    };
    const one = await save('2026-11-16');
    const two = await save('2026-10-16');
    const r = await Promise.all([one(), two()]);
    expect(r.map((x) => x.status).sort()).toEqual([201, 409]);
    expect(r.find((x) => x.status === 409)!.body.message).toMatch(/Someone else changed/);
    const list = await versions();
    expect(list.versions).toHaveLength(2);
    expect(list.revision).not.toBe(revision);
    // the loser's form still holds its change: with the new revision it gets a fresh preview
    const taken = list.versions[1].effectiveFrom.startsWith('2026-11-16');
    const again = await saveVersion(send, {
      effectiveFrom: taken ? '2026-10-16' : '2026-11-16',
      tariff: B,
    });
    expect(again.status).toBe(201);
    // an old revision is refused even when nothing past would change
    const late = await send('POST', '/cost/tariff/versions', {
      effectiveFrom: '2027-03-01',
      tariff: B,
      revision,
    });
    expect(late.status).toBe(409);
    expect(late.body.message).toMatch(/Someone else changed/);
  });

  it('the log has who, the old and new start and rates, and the months that got a new price', async () => {
    const audit = await app.get(AuditRepository).list({ limit: 100 });
    const first = audit.filter((a) => a.action === 'tariff_version_create').at(-1)!;
    expect(first.detail).toMatchObject({
      before: { tariff: { offPeakRatePerKwh: null } },
      after: { effectiveFrom: null, tariff: { offPeakRatePerKwh: 10 } },
    });
    const months = (first.detail as { months: unknown[] }).months;
    expect(months).toHaveLength(ALL_MONTHS.length);
    expect(months[0]).toEqual({ month: '2025-10', oldTotal: null, newTotal: 19800 });
    // the running month is kept as not yet whole
    expect(months.at(-1)).toMatchObject({ month: '2026-12', soFar: true });
    expect(first.time).toBeInstanceOf(Date);
  });

  it('deleting the only rates, when the first version has none, says no cost is left and must be confirmed', async () => {
    for (const v of (await versions()).versions.slice(2)) {
      const p = await preview({ action: 'delete', id: v.id });
      const q = p.confirm ? `?confirm=${p.confirm}` : '';
      expect((await del(`/cost/tariff/versions/${v.id}${q}`)).status).toBe(204);
    }
    const [first, second] = (await versions()).versions;
    // rates without energy rates can only be left over from before answer 149
    await sql((c) =>
      c.query('UPDATE app.tariff_version SET rates = $2::jsonb, updated_at = now() WHERE id = $1', [
        first.id,
        JSON.stringify({ ...A, peakRatePerKwh: null, offPeakRatePerKwh: null }),
      ]),
    );
    const p = await preview({ action: 'delete', id: second.id });
    expect(p).toMatchObject({ confirmRequired: true, noCostAfter: true });
    const refused = await del(`/cost/tariff/versions/${second.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.details.noCostAfter).toBe(true);
    expect((await del(`/cost/tariff/versions/${second.id}?confirm=${p.confirm}`)).status).toBe(204);
  });
});
