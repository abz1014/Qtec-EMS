import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';
import { seedHistory } from './history-seed';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

describe('history API e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    await seedHistory(fixture.dsn);
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const get = async (url: string): Promise<{ status: number; body: any }> => {
    const res = await app.inject({ method: 'GET', url: `/api/v1${url}` });
    return { status: res.statusCode, body: res.json() };
  };
  const badRequest = async (url: string, fragment: string) => {
    const r = await get(url);
    expect({ url, status: r.status }).toEqual({ url, status: 400 });
    expect(r.body).toMatchObject({ statusCode: 400, error: 'Bad Request' });
    expect(r.body.message).toContain(fragment);
  };

  describe('trend', () => {
    const trend = (q: string, dev = 'hist-1', key = 'p_total') =>
      get(`/devices/${dev}/tags/${key}/trend?${q}`);

    it('2 h span reads 1-minute data with quality information', async () => {
      const r = await trend('from=2025-03-10T00:00:00Z&to=2025-03-10T02:00:00Z');
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({
        deviceId: 'hist-1',
        tagKey: 'p_total',
        unit: 'W',
        resolution: '1m',
        from: '2025-03-10T00:00:00.000Z',
        to: '2025-03-10T02:00:00.000Z',
      });
      expect(r.body.points).toHaveLength(120);
      expect(r.body.points[0]).toEqual({
        ts: '2025-03-10T00:00:00.000Z',
        avg: 100,
        min: 99,
        max: 101,
        nGood: 6,
      });
      // The comm_fail minute has no good sample: null values, nGood 0.
      expect(r.body.points[5]).toEqual({
        ts: '2025-03-10T00:05:00.000Z',
        avg: null,
        min: null,
        max: null,
        nGood: 0,
      });
    });

    it('30 d span reads hourly data', async () => {
      const r = await trend('from=2025-02-20T00:00:00Z&to=2025-03-22T00:00:00Z');
      expect(r.status).toBe(200);
      expect(r.body.resolution).toBe('1h');
      expect(r.body.points.map((p: { ts: string }) => p.ts)).toEqual([
        '2025-03-10T00:00:00.000Z',
        '2025-03-10T01:00:00.000Z',
        '2025-03-10T02:00:00.000Z',
      ]);
      expect(r.body.points[0].nGood).toBe(59 * 6);
      expect(r.body.points[1].nGood).toBe(60 * 6);
    });

    it('1 y span reads daily (Asia/Karachi) data', async () => {
      const r = await trend('from=2024-12-01T00:00:00Z&to=2025-12-01T00:00:00Z');
      expect(r.status).toBe(200);
      expect(r.body.resolution).toBe('1d');
      expect(r.body.points).toHaveLength(1);
      expect(r.body.points[0].ts).toBe('2025-03-09T19:00:00.000Z');
      expect(r.body.points[0].nGood).toBe(179 * 6);
    });

    it('steps up to a coarser resolution when maxPoints would be exceeded', async () => {
      const r = await trend('from=2025-03-10T00:00:00Z&to=2025-03-10T02:00:00Z&maxPoints=10');
      expect(r.body.resolution).toBe('1h');
      expect(r.body.points).toHaveLength(2);
    });

    it('empty range gives no points and the expected resolution', async () => {
      const r = await trend('from=2025-05-01T00:00:00Z&to=2025-05-01T01:00:00Z');
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ resolution: '1m', points: [] });
    });

    it('accepts offsets, encoded or as a raw plus sign', async () => {
      const a = await trend('from=2025-03-10T05:00:00%2B05:00&to=2025-03-10T07:00:00%2B05:00');
      const b = await trend('from=2025-03-10T05:00:00+05:00&to=2025-03-10T07:00:00+05:00');
      expect(a.status).toBe(200);
      expect(a.body.from).toBe('2025-03-10T00:00:00.000Z');
      expect(b.body).toEqual(a.body);
    });

    it('returns 400 with a clear message for bad input', async () => {
      const base = '/devices/hist-1/tags/p_total/trend';
      await badRequest(`${base}`, 'from is required');
      await badRequest(`${base}?from=2025-03-10T00:00:00Z`, 'to is required');
      await badRequest(
        `${base}?from=yesterday&to=2025-03-10T00:00:00Z`,
        'from must be an ISO 8601',
      );
      await badRequest(`${base}?from=2025-03-10T00:00:00&to=2025-03-11T00:00:00Z`, 'from must be');
      await badRequest(`${base}?from=2025-02-30T00:00:00Z&to=2025-03-11T00:00:00Z`, 'from must be');
      await badRequest(
        `${base}?from=2025-03-11T00:00:00Z&to=2025-03-10T00:00:00Z`,
        'from must be earlier than to',
      );
      await badRequest(
        `${base}?from=2025-03-10T00:00:00Z&to=2025-03-10T00:00:00Z`,
        'from must be earlier than to',
      );
      await badRequest(
        `${base}?from=2019-01-01T00:00:00Z&to=2025-03-10T00:00:00Z`,
        'must not exceed 5 years',
      );
      const ok = 'from=2025-03-10T00:00:00Z&to=2025-03-10T02:00:00Z';
      for (const bad of ['9', '5001', 'abc', '-1', '10.5']) {
        await badRequest(`${base}?${ok}&maxPoints=${bad}`, 'maxPoints must be an integer');
      }
      await badRequest(`${base}?${ok}&from=2025-03-10T01:00:00Z`, 'from must be given once');
      await badRequest(`${base}?${ok}`.replace('p_total', 'bad%20key'), 'key must match');
    });

    it('accepts the maxPoints bounds', async () => {
      const ok = 'from=2025-03-10T00:00:00Z&to=2025-03-10T02:00:00Z';
      expect((await trend(`${ok}&maxPoints=10`)).status).toBe(200);
      expect((await trend(`${ok}&maxPoints=5000`)).status).toBe(200);
    });

    it('404 for an unknown device or tag', async () => {
      const ok = 'from=2025-03-10T00:00:00Z&to=2025-03-10T02:00:00Z';
      const d = await trend(ok, 'nope');
      expect(d.status).toBe(404);
      expect(d.body.message).toBe('device "nope" not found');
      const t = await trend(ok, 'hist-1', 'nope');
      expect(t.status).toBe(404);
      expect(t.body.message).toBe('tag "nope" not found on device "hist-1"');
    });
  });

  describe('energy', () => {
    const energy = (q: string) => get(`/energy?${q}`);

    it('complete Karachi day: energy as string, kWh as number, flags', async () => {
      const r = await energy(
        'deviceId=hist-1&tagKey=e_import&grain=day&from=2025-03-10T19:00:00Z&to=2025-03-11T19:00:00Z',
      );
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ grain: 'day', from: '2025-03-10T19:00:00.000Z' });
      expect(r.body.tags).toEqual([
        {
          deviceId: 'hist-1',
          tagKey: 'e_import',
          unit: 'Wh',
          series: [
            {
              ts: '2025-03-10T19:00:00.000Z',
              energy: '14400',
              energyKwh: 14.4,
              nOk: 1440,
              nGap: 0,
              nReset: 0,
              minutes: 1440,
              expectedMinutes: 1440,
              complete: true,
            },
          ],
        },
      ]);
    });

    it('hour grain', async () => {
      const r = await energy(
        'deviceId=hist-1&tagKey=e_import&grain=hour&from=2025-03-10T19:00:00Z&to=2025-03-10T21:00:00Z',
      );
      const s = r.body.tags[0].series;
      expect(s).toHaveLength(2);
      expect(s[0]).toMatchObject({ ts: '2025-03-10T19:00:00.000Z', energy: '600', complete: true });
    });

    it('month grain sums Karachi days and is incomplete when data is missing', async () => {
      const r = await energy(
        'deviceId=hist-1&tagKey=e_import&grain=month&from=2025-02-28T19:00:00Z&to=2025-03-31T19:00:00Z',
      );
      const s = r.body.tags[0].series;
      expect(s).toHaveLength(1);
      expect(s[0]).toMatchObject({
        ts: '2025-02-28T19:00:00.000Z',
        energy: '14400',
        minutes: 1440,
        complete: false,
      });
      expect(s[0].expectedMinutes).toBeGreaterThan(1440);
    });

    it('reset day: no spike, reset counted, incomplete', async () => {
      const r = await energy(
        'deviceId=hist-1&tagKey=e_export&grain=day&from=2025-03-11T19:00:00Z&to=2025-03-12T19:00:00Z',
      );
      expect(r.body.tags[0].series).toEqual([
        expect.objectContaining({
          ts: '2025-03-11T19:00:00.000Z',
          energy: '80',
          energyKwh: 0.08,
          nOk: 8,
          minutes: 9,
          nReset: 1,
          nGap: 0,
          complete: false,
        }),
      ]);
    });

    it('accepts repeated and comma-separated tagKey; no kWh for non-Wh units', async () => {
      const r = await energy(
        'deviceId=hist-1&tagKey=e_react,e_export&tagKey=e_import&grain=day&from=2025-03-11T19:00:00Z&to=2025-03-12T19:00:00Z',
      );
      expect(r.status).toBe(200);
      expect(r.body.tags.map((t: { tagKey: string }) => t.tagKey)).toEqual([
        'e_react',
        'e_export',
        'e_import',
      ]);
      const react = r.body.tags[0];
      expect(react.unit).toBe('VARh');
      expect(react.series[0].energy).toBe('90');
      expect(react.series[0]).not.toHaveProperty('energyKwh');
      expect(r.body.tags[2].series).toEqual([]);
    });

    it('rejects non-counter tags and bad input with 400', async () => {
      const win = 'from=2025-03-10T19:00:00Z&to=2025-03-11T19:00:00Z';
      await badRequest(`/energy?deviceId=hist-1&tagKey=p_total&grain=day&${win}`, 'counter tags');
      await badRequest(`/energy?tagKey=e_import&grain=day&${win}`, 'deviceId is required');
      await badRequest(`/energy?deviceId=hist-1&grain=day&${win}`, 'tagKey is required');
      await badRequest(`/energy?deviceId=hist-1&tagKey=e_import&${win}`, 'grain is required');
      await badRequest(
        `/energy?deviceId=hist-1&tagKey=e_import&grain=week&${win}`,
        'grain must be one of hour, day, month',
      );
      await badRequest(`/energy?deviceId=hist-1&tagKey=e_import&grain=day`, 'from is required');
      await badRequest(
        `/energy?deviceId=hist-1&tagKey=a%20b&grain=day&${win}`,
        'tagKey entries must match',
      );
      const many = Array.from({ length: 51 }, (_, i) => `k${i}`).join(',');
      await badRequest(`/energy?deviceId=hist-1&tagKey=${many}&grain=day&${win}`, 'at most 50');
      await badRequest(
        `/energy?deviceId=hist-1&tagKey=e_import&grain=hour&from=2025-01-01T00:00:00Z&to=2025-06-01T00:00:00Z`,
        '62 days',
      );
    });

    it('accepts exactly 50 tags (then 404 for the unknown ones)', async () => {
      const keys = Array.from({ length: 50 }, (_, i) => `k${i}`).join(',');
      const r = await energy(
        `deviceId=hist-1&tagKey=${keys}&grain=day&from=2025-03-10T19:00:00Z&to=2025-03-11T19:00:00Z`,
      );
      expect(r.status).toBe(404);
    });

    it('404 for an unknown device or tag', async () => {
      const win = 'grain=day&from=2025-03-10T19:00:00Z&to=2025-03-11T19:00:00Z';
      const r = await energy(`deviceId=nope&tagKey=e_import&${win}`);
      expect(r.status).toBe(404);
      expect(r.body.message).toBe('tag "e_import" not found on device "nope"');
      expect((await energy(`deviceId=hist-1&tagKey=nope&${win}`)).status).toBe(404);
    });
  });

  describe('events', () => {
    const events = (q = '') => get(`/events${q ? '?' + q : ''}`);

    it('newest first, with UTC microsecond time, null device and JSON detail', async () => {
      const r = await events('limit=5');
      expect(r.status).toBe(200);
      expect(r.body.items).toHaveLength(5);
      expect(r.body.items[0]).toEqual({
        id: '00000000-0000-0000-0002-000000000001',
        time: '2025-03-10T12:00:00.123456Z',
        deviceId: null,
        kind: 'service_start',
        detail: { version: '1' },
      });
      expect(r.body.items[1].time).toBe('2025-03-10T00:30:00.000003Z');
      expect(r.body.nextCursor).toEqual(expect.any(String));
    });

    it('default limit returns everything when it fits, with no next cursor', async () => {
      const r = await events();
      expect(r.body.items).toHaveLength(34);
      expect(r.body.nextCursor).toBeNull();
      const hist = r.body.items.find((e: { detail: { n?: number } }) => e.detail.n === 4);
      expect(hist.detail).toEqual({ n: 4, nested: { ok: true } });
    });

    it('pages are stable: no duplicates or gaps, even when newer events arrive mid-walk', async () => {
      const all = (await events('limit=500')).body.items as { id: string; time: string }[];
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      const extra = new Client({ connectionString: fixture.dsn });
      await extra.connect();
      try {
        do {
          const r: { body: { items: { id: string }[]; nextCursor: string | null } } = await get(
            `/events?limit=7${cursor ? `&cursor=${cursor}` : ''}`,
          );
          seen.push(...r.body.items.map((e) => e.id));
          cursor = r.body.nextCursor;
          pages++;
          if (pages === 1) {
            await extra.query(
              `INSERT INTO event (id, time, device_id, kind, detail) VALUES
                 ('00000000-0000-0000-0003-000000000001', '2025-03-11T00:00:00Z', 'hist-1', 'late', '{}'),
                 ('00000000-0000-0000-0003-000000000002', '2025-03-11T00:00:00Z', 'hist-1', 'late', '{}')`,
            );
          }
        } while (cursor);
      } finally {
        await extra.query(`DELETE FROM event WHERE kind = 'late'`);
        await extra.end();
      }
      expect(pages).toBe(5); // 34 events, 7 per page
      expect(seen).toEqual(all.map((e) => e.id));
      expect(new Set(seen).size).toBe(34);
    });

    it('breaks ties between identical timestamps by id', async () => {
      // Three events share each timestamp; a page size of 2 splits those groups.
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const r: { body: { items: { id: string }[]; nextCursor: string | null } } = await get(
          `/events?deviceId=hist-1&limit=2${cursor ? `&cursor=${cursor}` : ''}`,
        );
        seen.push(...r.body.items.map((e) => e.id));
        cursor = r.body.nextCursor;
      } while (cursor);
      expect(seen).toHaveLength(33);
      expect(new Set(seen).size).toBe(33);
      const unpaged = (await events('deviceId=hist-1&limit=500')).body.items;
      expect(seen).toEqual(unpaged.map((e: { id: string }) => e.id));
    });

    it('filters by device, kind and time range', async () => {
      expect((await events('deviceId=hist-1')).body.items).toHaveLength(33);
      const k = (await events('kind=counter_reset')).body.items;
      expect(k).toHaveLength(10);
      expect(k.every((e: { kind: string }) => e.kind === 'counter_reset')).toBe(true);
      // from inclusive, to exclusive: events 3,4,5 sit at 00:01.
      const t = await events('from=2025-03-10T00:01:00Z&to=2025-03-10T00:02:00Z');
      expect(t.body.items).toHaveLength(3);
      expect(
        t.body.items.every((e: { time: string }) => e.time.startsWith('2025-03-10T00:01:00')),
      ).toBe(true);
    });

    it('400 for bad input, 404 for an unknown device', async () => {
      await badRequest('/events?limit=0', 'limit must be an integer between 1 and 500');
      await badRequest('/events?limit=501', 'limit must be an integer between 1 and 500');
      await badRequest('/events?limit=x', 'limit must be');
      await badRequest('/events?cursor=garbage', 'cursor is invalid');
      await badRequest(
        `/events?cursor=${Buffer.from('[1,2]').toString('base64url')}`,
        'cursor is invalid',
      );
      await badRequest('/events?from=nope', 'from must be an ISO 8601');
      await badRequest(
        '/events?from=2025-03-11T00:00:00Z&to=2025-03-10T00:00:00Z',
        'from must be earlier than to',
      );
      await badRequest('/events?kind=a%20b', 'kind must match');
      await badRequest('/events?deviceId=a%27b', 'deviceId must match');
      const r = await events('deviceId=nope');
      expect(r.status).toBe(404);
    });
  });

  it('exposes no write methods on the history routes', async () => {
    for (const url of ['/api/v1/energy', '/api/v1/events']) {
      expect((await app.inject({ method: 'POST', url })).statusCode).toBe(404);
    }
  });
});
