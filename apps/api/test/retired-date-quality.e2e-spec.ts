import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';
import { setRates, type Send } from './tariff-save';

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
           ('m-hr', 's1', 'Retired on the hour', 'generic', 82, 'tcp1', false),
           ('m-nodate', 's1', 'Retired no date', 'generic', 83, 'tcp1', false)`,
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter)
         SELECT d, 'e_act_del', 'Wh', true FROM unnest(ARRAY['m-live','m-mid','m-hr','m-nodate']) d`,
      );
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT TIMESTAMPTZ '2025-03-14T00:00:00Z' + i * INTERVAL '1 minute', t.id, 1000 + 1000 * i, 0
           FROM generate_series(0, 4320) AS i
           CROSS JOIN tag t WHERE t.key = 'e_act_del'`,
      );
      // demand: p_total (kW) every minute from 2025-03-15T00:00Z; the retired meters' data stops at their date
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter)
         SELECT d, 'p_total', 'kW', false FROM unnest(ARRAY['m-live','m-mid','m-hr']) d`,
      );
      await c.query(
        `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
         SELECT TIMESTAMPTZ '2025-03-15T00:00:00Z' + i * INTERVAL '1 minute', t.id, 100, 99, 101, 6, 6, 0
           FROM generate_series(0, 719) AS i
           JOIN tag t ON t.key = 'p_total'
          WHERE t.device_id = 'm-live'
             OR (t.device_id = 'm-hr' AND i < 420)
             OR (t.device_id = 'm-mid' AND i < 390)`,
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
          {
            id: 'n-nodate',
            parentId: 'plant',
            kind: 'meter',
            name: 'NoDate',
            deviceId: 'm-nodate',
          },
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
    expect(r.notes).toEqual([
      'Mid: 1 hour only partly reported.',
      // D4: the hour holding the retirement date counts in full, so Mid is at 92% (open question, #320)
      'The totals are partial: incomplete data (Mid: 92% of period).',
    ]);
    expect(r.table.rows).toHaveLength(7);
  });

  it('days after a mid-hour date are not "no data"; only the cut day is partly reported', async () => {
    const r = await preview('2025-03-14T00:00:00Z', '2025-03-17T00:00:00Z', 'day');
    expect(r.notes).toEqual([
      'Mid: 1 day only partly reported.',
      // D4: the hour holding the retirement date counts in full, so Mid is at 92% (open question, #320)
      'The totals are partial: incomplete data (Mid: 92% of period).',
    ]);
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

  it('demand report: no "lower bound" note for the periods after the retirement date of a meter', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/reports/preview',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        template: 'demand_mdi',
        includeQuality: true,
        sources: [
          { kind: 'device', id: 'm-live' },
          { kind: 'device', id: 'm-hr' },
        ],
        period: 'custom',
        from: '2025-03-15T00:00:00Z',
        to: '2025-03-15T12:00:00Z',
        rollup: 'hour',
      }),
    });
    expect(res.statusCode).toBe(200);
    const doc = res.json() as { notes: string[] };
    expect(doc.notes.join(' ')).not.toMatch(/lower bound|no demand reading/);
  });

  describe('a retired meter viewed alone for a period wholly after its date says "not counted"', () => {
    const FROM = '2025-03-16T00:00:00Z';
    const TO = '2025-03-17T00:00:00Z';
    const report = async (template: string, extra: Record<string, unknown> = {}) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/reports/preview',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({
          template,
          includeQuality: true,
          sources: [{ kind: 'device', id: 'm-hr' }],
          period: 'custom',
          from: FROM,
          to: TO,
          rollup: 'day',
          ...extra,
        }),
      });
      expect(res.statusCode).toBe(200);
      return (res.json() as { notes: string[] }).notes.join(' | ');
    };

    it('cost: only "was not counted", no "no energy data" or "MDI incomplete"', async () => {
      const send: Send = async (method, url, body) => {
        const res = await app.inject({
          method,
          url: `/api/v1${url}`,
          headers: body === undefined ? {} : { 'content-type': 'application/json' },
          ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
        });
        return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
      };
      await setRates(send, {
        schemaVersion: 1,
        currency: 'PKR',
        peakWindows: [{ startHour: 18, endHour: 22 }],
        peakRatePerKwh: 41,
        offPeakRatePerKwh: 32,
        mdiRatePerKw: 1250,
        fixedChargePerMonth: 150000,
      });
      const r = await get(`/cost?from=${FROM}&to=${TO}&nodeIds=n-hr`);
      expect(r.warnings).toEqual(['meter m-hr is retired and was not counted']);
    });

    it('energy usage and demand: "not counted", not "showing its own history" or a data gap', async () => {
      for (const template of ['energy_usage', 'demand_mdi']) {
        const notes = await report(template);
        expect(notes).toContain('Retired meter: not counted in totals');
        expect(notes).not.toMatch(
          /own history|own data|no data|no readings|no demand reading|lower bound/,
        );
      }
    });

    it('data health: "not counted", not "no analog data in the period"', async () => {
      const notes = await report('data_health');
      expect(notes).toContain('Retired meter: not counted in totals');
      expect(notes).not.toMatch(/own history|own data|no analog data/);
    });

    it('CO2: the retired meter is never listed as missing (no "The total is partial" note)', async () => {
      const notes = await report('co2');
      expect(notes).toContain('Retired meter: not counted in totals');
      expect(notes).not.toMatch(/total is partial|0 of 1 meter/);
    });

    it('Energy Usage with the quality notes off still says "not counted", and the cost tile does not ask for a tariff', async () => {
      // a tariff IS set (energy rates only, so a period with no energy has no cost to show)
      const send: Send = async (method, url, body) => {
        const res = await app.inject({
          method,
          url: `/api/v1${url}`,
          headers: body === undefined ? {} : { 'content-type': 'application/json' },
          ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
        });
        return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
      };
      await setRates(send, {
        schemaVersion: 1,
        currency: 'PKR',
        peakWindows: [{ startHour: 18, endHour: 22 }],
        peakRatePerKwh: 41,
        offPeakRatePerKwh: 32,
        mdiRatePerKw: null,
        fixedChargePerMonth: null,
      });
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/reports/preview',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({
          template: 'energy_usage',
          includeQuality: false,
          sources: [{ kind: 'device', id: 'm-hr' }],
          period: 'custom',
          from: FROM,
          to: TO,
          rollup: 'day',
        }),
      });
      expect(res.statusCode).toBe(200);
      const doc = res.json() as {
        notes: string[];
        kpis: { label: string; note?: string }[];
      };
      expect(doc.notes).toContain('Hr: Retired meter: not counted in totals.');
      const cost = doc.kpis.find((k) => k.label === 'Energy cost');
      expect(cost?.note).toBe('Retired meter: not counted in totals');
      expect(cost?.note).not.toMatch(/tariff/i);
    });

    it('a retired meter with no date keeps the old wording (own history shown)', async () => {
      const notes = await report('energy_usage', { sources: [{ kind: 'device', id: 'm-nodate' }] });
      expect(notes).not.toContain('not counted in totals');
    });
  });
});
