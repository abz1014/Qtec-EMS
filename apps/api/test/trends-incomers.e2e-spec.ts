import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const node = (
  id: string,
  parentId: string | null,
  kind: string,
  extra: Record<string, unknown> = {},
) => ({ id, parentId, kind, name: `Name ${id}`, ...extra });

// Two incomers (no site total). Their reactive power is stored with the PM5500 spelling 'kVAR'.
const DOC = {
  siteId: 's1',
  nodes: [
    node('plant', null, 'site'),
    node('utility', 'plant', 'supply'),
    node('t1', 'utility', 'transformer'),
    node('t2', 'utility', 'transformer'),
    node('i1', 't1', 'meter', { deviceId: 'inc-1', isTotal: true }),
    node('i2', 't2', 'meter', { deviceId: 'inc-2', isTotal: true }),
  ],
};

const FROM = '2025-03-10T00:00:00Z';
const TO = '2025-03-10T01:00:00Z';

describe('trends: a node with two incomers sums kVAR (unit case)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      for (const [id, unitId, base] of [
        ['inc-1', 31, 10],
        ['inc-2', 32, 1],
      ] as const) {
        await c.query(
          `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
           VALUES ($1, 's1', $1, 'schneider_pm5500', $2, 'tcp1', true)`,
          [id, unitId],
        );
        await c.query(
          `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ($1, 'q_total', 'kVAR', false)`,
          [id],
        );
        await c.query(
          `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
           SELECT TIMESTAMPTZ '2025-03-10T00:00:00Z' + i * INTERVAL '1 minute', t.id,
                  $2::float8 + i, $2::float8 + i, $2::float8 + i, 6, 6, 0
             FROM generate_series(0, 59) AS i
             CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = $1 AND key = 'q_total') t`,
          [id, base],
        );
      }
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
      headers: { 'if-match': '0' },
      payload: DOC,
    });
    expect(put.statusCode).toBe(200);
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  it('the node reads the sum of both incomers, per minute', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/trends?series=node:plant:q_total&from=${FROM}&to=${TO}`,
    });
    expect(res.statusCode).toBe(200);
    const s = res.json().series[0];
    expect(s).toMatchObject({ deviceId: null, unit: 'kVAR', note: 'sum of 2 meters' });
    expect(s.points).toHaveLength(60);
    expect(s.points[0].avg).toBe(11); // 10 + 1
    expect(s.points[59].avg).toBe(129); // 69 + 60
  });
});
