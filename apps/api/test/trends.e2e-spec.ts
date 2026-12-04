import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';
import { seedHistory } from './history-seed';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const node = (
  id: string,
  parentId: string | null,
  kind: string,
  extra: Record<string, unknown> = {},
) => ({ id, parentId, kind, name: `Name ${id}`, ...extra });

// hist-1 (seeded history, enabled) is the plant Total; mtr-11 (fixture, disabled) is the retired
// Total of area-old; area-empty has no meter.
const DOC = {
  siteId: 's1',
  nodes: [
    node('plant', null, 'site'),
    node('inc', 'plant', 'meter', { deviceId: 'hist-1', isTotal: true }),
    node('area-old', 'plant', 'area'),
    node('old-total', 'area-old', 'meter', { deviceId: 'mtr-11', isTotal: true }),
    node('area-empty', 'plant', 'area'),
  ],
};

const FROM = '2025-03-10T00:00:00Z';
const TO = '2025-03-10T03:00:00Z';

describe('trends batch and device stats e2e', () => {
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
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: { 'if-match': '0' },
      payload: DOC,
    });
    expect(put.statusCode).toBe(200);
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

  describe('GET /trends', () => {
    it('reads a device series and a node (its Total meter) with one shared resolution', async () => {
      const r = await get(
        `/trends?series=hist-1:p_total,node:plant:p_total:right&from=${FROM}&to=${TO}`,
      );
      expect(r.status).toBe(200);
      expect(r.body.resolution).toBe('1m');
      expect(r.body.series).toHaveLength(2);
      expect(r.body.series[0]).toMatchObject({ deviceId: 'hist-1', unit: 'W', axis: 'left' });
      expect(r.body.series[1]).toMatchObject({
        source: { kind: 'node', id: 'plant' },
        deviceId: 'hist-1',
        axis: 'right',
      });
      expect(r.body.series[0].points).toHaveLength(180);
      expect(r.body.series[1].points).toEqual(r.body.series[0].points);
      expect(r.body.series[0].points[0]).toEqual({
        ts: '2025-03-10T00:00:00.000Z',
        avg: 100,
        min: 99,
        max: 101,
        nGood: 6,
      });
    });

    it('answers per-series errors, never a 404', async () => {
      const r = await get(
        `/trends?series=nope:p_total,hist-1:zzz,node:ghost:p_total,node:area-old:p_total,node:area-empty:p_total&from=${FROM}&to=${TO}`,
      );
      expect(r.status).toBe(200);
      expect(r.body.series.map((s: { error?: string }) => s.error)).toEqual([
        'not_found',
        'not_found',
        'not_found',
        'no_total_meter', // retired Total meter is never counted
        'no_total_meter', // no meter at all
      ]);
    });

    it('rejects a missing, malformed or oversized series list with 400', async () => {
      expect((await get(`/trends?from=${FROM}&to=${TO}`)).status).toBe(400);
      expect((await get(`/trends?series=hist-1&from=${FROM}&to=${TO}`)).status).toBe(400);
      const many = Array.from({ length: 13 }, (_, i) => `d${i}:p_total`).join(',');
      expect((await get(`/trends?series=${many}&from=${FROM}&to=${TO}`)).status).toBe(400);
    });

    it('steps every series up to 1h when maxPoints is small', async () => {
      const r = await get(`/trends?series=hist-1:p_total&from=${FROM}&to=${TO}&maxPoints=100`);
      expect(r.body.resolution).toBe('1h');
      expect(r.body.series[0].points.length).toBeLessThanOrEqual(3);
    });
  });

  describe('GET /devices/:id/stats', () => {
    it('min/max with timestamps to the minute, plus the average', async () => {
      const r = await get(`/devices/hist-1/stats?keys=p_total&from=${FROM}&to=${TO}`);
      expect(r.status).toBe(200);
      expect(r.body.resolution).toBe('1m');
      expect(r.body.stats[0]).toMatchObject({
        key: 'p_total',
        unit: 'W',
        min: 99,
        minAt: '2025-03-10T00:00:00.000Z',
        max: 280,
        maxAt: '2025-03-10T02:59:00.000Z',
        resolution: '1m',
      });
      // minute 5 has no good sample and is excluded: (sum of 100+i for i in 0..179, minus 105) / 179
      expect(r.body.stats[0].avg).toBeCloseTo(34005 / 179, 6);
    });

    it('uses sample_1h beyond 2 days and still finds the minute', async () => {
      const r = await get(
        `/devices/hist-1/stats?keys=p_total&from=2025-03-08T00:00:00Z&to=2025-03-12T00:00:00Z`,
      );
      expect(r.body.resolution).toBe('1h');
      expect(r.body.stats[0]).toMatchObject({
        min: 99,
        max: 280,
        maxAt: '2025-03-10T02:59:00.000Z',
      });
    });

    it('flags counter and unknown keys, 404 for an unknown device, 400 without keys', async () => {
      const r = await get(`/devices/hist-1/stats?keys=e_import,zzz&from=${FROM}&to=${TO}`);
      expect(r.body.stats.map((s: { error: string }) => s.error)).toEqual([
        'not_analog',
        'not_found',
      ]);
      expect((await get(`/devices/nope/stats?keys=p_total&from=${FROM}&to=${TO}`)).status).toBe(
        404,
      );
      expect((await get(`/devices/hist-1/stats?from=${FROM}&to=${TO}`)).status).toBe(400);
    });
  });
});
