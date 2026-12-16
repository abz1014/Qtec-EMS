import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/**
 * C-4 / OD-05: what the totals and the quality notes show for a meter retired in the MIDDLE of an hour, and for
 * the periods after the retirement date. These pin today's behaviour; they do not decide it (owner question).
 * m-live and m-mid read 60 kWh per hour (1000 Wh per minute) from 2025-03-14T00:00Z for 3 days. m-mid is retired at
 * 2025-03-15T06:30:00Z.
 */
const RETIRED_AT = '2025-03-15T06:30:00Z';

describe('retired meter: mid-hour date and the quality notes after it (C-4, OD-05) e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(
        `SELECT alter_job(job_id, scheduled => false)
           FROM timescaledb_information.jobs WHERE job_id >= 1000`,
      );
      await c.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled) VALUES
           ('m-live', 's1', 'Live', 'generic', 80, 'tcp1', true),
           ('m-mid', 's1', 'Retired mid hour', 'generic', 81, 'tcp1', false),
           ('m-hr', 's1', 'Retired on the hour', 'generic', 82, 'tcp1', false)`,
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter)
         SELECT d, 'e_act_del', 'Wh', true FROM unnest(ARRAY['m-live','m-mid','m-hr']) d`,
      );
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT TIMESTAMPTZ '2025-03-14T00:00:00Z' + i * INTERVAL '1 minute', t.id, 1000 + 1000 * i, 0
           FROM generate_series(0, 4320) AS i
           CROSS JOIN tag t WHERE t.key = 'e_act_del'`,
      );
      await c.query(
        `SELECT ems_compute_energy('2025-03-13T00:00:00Z'::timestamptz, '2025-03-18T00:00:00Z'::timestamptz)`,
      );
      for (const cagg of ['energy_1h', 'energy_1d']) {
        await c.query(
          `CALL refresh_continuous_aggregate('${cagg}', '2025-03-01T00:00:00Z'::timestamptz, '2025-03-25T00:00:00Z'::timestamptz)`,
        );
      }
      await c.query(
        `INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('m-mid', $1), ('m-hr', $2)`,
        [RETIRED_AT, '2025-03-15T07:00:00Z'],
      );
    } finally {
      await c.end();
    }
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: { 'if-match': '0', 'content-type': 'application/json' },
      payload: JSON.stringify({
        siteId: 's1',
        nodes: [
          { id: 'plant', parentId: null, kind: 'site', name: 'Plant' },
          { id: 'n-live', parentId: 'plant', kind: 'meter', name: 'Live', deviceId: 'm-live' },
          { id: 'n-mid', parentId: 'plant', kind: 'meter', name: 'Mid', deviceId: 'm-mid' },
          { id: 'n-hr', parentId: 'plant', kind: 'meter', name: 'Hr', deviceId: 'm-hr' },
        ],
      }),
    });
    expect(put.statusCode).toBe(200);
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const get = async (url: string): Promise<any> => {
    const res = await app.inject({ method: 'GET', url: `/api/v1${url}` });
    expect(res.statusCode).toBe(200);
    return res.json();
  };

  it('PINS TODAY: a date in the middle of an hour counts that whole hour (not cut to the minute)', async () => {
    const r = await get(
      `/energy/nodes?tagKey=e_act_del&from=2025-03-15T00:00:00Z&to=2025-03-15T12:00:00Z&grain=hour`,
    );
    const dev = r.devices.find((d: { deviceId: string }) => d.deviceId === 'm-mid');
    // hours 00:00 .. 06:00 are returned: 7 buckets of 60 kWh = 420 kWh, not 6.5 h = 390 kWh
    expect(dev.series).toHaveLength(7);
    expect(dev.total).toBe(420);
    const last = dev.series[6];
    expect(last.ts).toBe('2025-03-15T06:00:00.000Z');
  });

  it('PINS TODAY: the hour holding the date shows 60 minutes against 30 expected, so it is not complete', async () => {
    const r = await get(
      `/energy/nodes?tagKey=e_act_del&from=2025-03-15T00:00:00Z&to=2025-03-15T12:00:00Z&grain=hour`,
    );
    const dev = r.devices.find((d: { deviceId: string }) => d.deviceId === 'm-mid');
    expect(dev.series[6]).toMatchObject({ minutes: 60, expectedMinutes: 30, complete: false });
    expect(dev.complete).toBe(false);
    expect(dev.countedUntil).toBe('2025-03-15T06:30:00.000Z');
    // the hours before the cut hour are complete
    expect(dev.series.slice(0, 6).every((b: { complete: boolean }) => b.complete)).toBe(true);
  });

  const preview = async (from: string, to: string, rollup: 'hour' | 'day', dev = 'm-mid') => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/reports/preview',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        template: 'energy_usage',
        includeQuality: true,
        sources: [{ kind: 'device', id: dev }],
        period: 'custom',
        from,
        to,
        rollup,
      }),
    });
    expect(res.statusCode).toBe(200);
    return res.json() as { notes: string[]; table: { rows: unknown[][] } };
  };

  it('hours after the date are not reported as "no data" (only the cut hour is called partly reported)', async () => {
    const r = await preview('2025-03-15T00:00:00Z', '2025-03-15T12:00:00Z', 'hour');
    expect(r.notes).toEqual(['Mid: 1 hour only partly reported.']);
    expect(r.table.rows).toHaveLength(7);
  });

  it('days after a mid-hour date are not "no data"; only the cut day is partly reported', async () => {
    const r = await preview('2025-03-14T00:00:00Z', '2025-03-17T00:00:00Z', 'day');
    expect(r.notes).toEqual(['Mid: 1 day only partly reported.']);
  });

  it('a date on a whole hour gives clean notes after it: no "no data", no partial', async () => {
    const day = await preview('2025-03-14T00:00:00Z', '2025-03-17T00:00:00Z', 'day', 'm-hr');
    expect(day.notes).toEqual([]);
    const hour = await preview('2025-03-15T00:00:00Z', '2025-03-15T12:00:00Z', 'hour', 'm-hr');
    expect(hour.notes).toEqual([]);
    const r = await get(
      '/energy/nodes?tagKey=e_act_del&from=2025-03-15T00:00:00Z&to=2025-03-15T12:00:00Z&grain=hour',
    );
    const dev = r.devices.find((d: { deviceId: string }) => d.deviceId === 'm-hr');
    expect(dev).toMatchObject({ complete: true, total: 420 });
  });

  it('a window entirely after the date still says the meter is not counted, not "no data"', async () => {
    const r = await preview('2025-03-16T00:00:00Z', '2025-03-17T00:00:00Z', 'day');
    expect(r.notes.join(' ')).not.toMatch(/with no data/);
  });
});
