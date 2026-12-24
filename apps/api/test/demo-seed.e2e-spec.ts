/**
 * The demo data script (tools/demo/seed-demo-story.mjs, plan item F-15) against a throwaway database, read back
 * through the real API. Needs the built API and contracts (pnpm -r build): the script runs the API CLI.
 */
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const script = resolve(__dirname, '..', '..', '..', 'tools', 'demo', 'seed-demo-story.mjs');
const MIN = 60_000;
// One fixed end for the whole file, yesterday at 15:00 Pakistan time: a working hour, when the Compressors are a large
// share of the load (the script refuses an end more than 30 days from now).
const DAY = 24 * 60 * MIN;
const END = new Date(Math.floor(Date.now() / DAY - 1) * DAY + 10 * 60 * MIN).toISOString();

// Each run of the script writes about a million rows; two in one test take minutes on a busy PC.
jest.setTimeout(400_000);

describe('demo data script', () => {
  let fixture: Fixture;
  let db: Client;
  let app: NestFastifyApplication | undefined;
  let dbName: string;

  const seed = () =>
    spawnSync(process.execPath, [script, '--confirm-db', dbName, '--days', '7', '--end', END], {
      env: { ...process.env, DATABASE_URL: fixture.dsn },
      encoding: 'utf8',
    });
  const rows = async (sql: string): Promise<Record<string, unknown>[]> =>
    (await db.query(sql)).rows as Record<string, unknown>[];
  const seedOk = () => {
    const r = seed();
    expect({ status: r.status, err: r.stderr }).toEqual({ status: 0, err: '' });
  };
  const written = () =>
    rows(`SELECT (SELECT count(*) FROM site) AS sites, (SELECT count(*) FROM device) AS devices,
                 (SELECT count(*) FROM tag) AS tags, (SELECT count(*) FROM counter_reading) AS counters,
                 (SELECT count(*) FROM sample_1m) AS samples, (SELECT count(*) FROM app.alarm) AS alarms,
                 (SELECT count(*) FROM app.site_setting) AS site_settings,
                 (SELECT count(*) FROM app.system_setting) AS system_settings`);

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    dbName = new URL(fixture.dsn).pathname.slice(1);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
  });

  afterAll(async () => {
    await app?.close();
    await db.end();
    await fixture.drop();
  });

  it('refuses a database that holds another site, and writes nothing', async () => {
    const before = await written();
    const r = seed(); // the fixture holds site s1 with its own meters
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('holds a site the script did not create ("s1")');
    expect(r.stderr).toContain('Nothing was written.');
    expect(await written()).toEqual(before);
  });

  it('leaves only acknowledged past alarms on a demo-only database', async () => {
    await db.query('DELETE FROM tag');
    await db.query('DELETE FROM device');
    await db.query('DELETE FROM site');
    seedOk();
    expect(
      await rows(
        `SELECT kind, state, acknowledged_at IS NOT NULL AS acked FROM app.alarm ORDER BY kind`,
      ),
    ).toEqual(
      ['comm_loss', 'demand_mdi', 'power_factor', 'voltage_ln'].map((kind) => ({
        kind,
        state: 'cleared',
        acked: true,
      })),
    );
  });

  // The live alarm is the Compressors' low power factor. The incomer must stay above the 0.9 rule meanwhile.
  it('keeps the incomer power factor above 0.9 while the Compressors run low', async () => {
    const [r] = await rows(
      `SELECT min(s.avg) AS incomer FROM sample_1m s JOIN tag t ON t.id = s.tag_id
        WHERE t.device_id = 'dm-01' AND t.key = 'pf_total'`,
    );
    expect(Number(r!.incomer)).toBeGreaterThan(0.905);
  });

  it('gives the same data on a second run and drops alarms left by an earlier session', async () => {
    const snapshot = async () => {
      const out: unknown[] = [];
      for (const q of [
        `SELECT time, tag_id, value FROM counter_reading`,
        `SELECT bucket, tag_id, avg, min, max FROM sample_1m`,
        `SELECT time, tag_id, value FROM sample`,
        `SELECT bucket, tag_id, delta, status FROM energy_1m`,
        `SELECT id, kind, device_id, state, started_at, cleared_at, acknowledged_at, peak_value, detail FROM app.alarm`,
        `SELECT alarm_id, time, kind, value, note FROM app.alarm_transition`,
        `SELECT id, time, device_id, kind FROM event`,
        `SELECT id, parent_id, device_id, is_total FROM app.hierarchy_node`,
      ]) {
        out.push(
          await rows(
            `SELECT count(*), md5(string_agg(x::text, '|' ORDER BY x::text)) FROM (${q}) x`,
          ),
        );
      }
      return out;
    };
    const first = await snapshot();
    // what an API session leaves behind: a past alarm, an acknowledged live one, and the one still to acknowledge
    const leftover = (state: string, acked: boolean, kind: string, device: string) =>
      db.query(
        `INSERT INTO app.alarm (id, site_id, kind, device_id, priority, state, started_at, cleared_at, acknowledged_at, direction, detail)
         VALUES (gen_random_uuid(), 'demo-plant', $1, $2, 'low', $3, now(),
                 CASE WHEN $3 = 'cleared' THEN now() END, CASE WHEN $4 THEN now() END, 'lost', '{}'::jsonb)`,
        [kind, device, state, acked],
      );
    await leftover('cleared', false, 'comm_loss', 'dm-02');
    await leftover('active', true, 'comm_loss', 'dm-03');
    seedOk();
    expect(await snapshot()).toEqual(first);

    await leftover('active', false, 'power_factor', 'dm-04');
    seedOk();
    expect(
      await rows(`SELECT kind, device_id FROM app.alarm WHERE acknowledged_at IS NULL`),
    ).toEqual([{ kind: 'power_factor', device_id: 'dm-04' }]);
  });

  it('refuses a meter it did not create inside the demo site', async () => {
    await db.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ('real-1', 'demo-plant', 'Real meter', 'generic', 40, 'tcp1', true)`,
    );
    const before = await written();
    const r = seed();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('holds a meter the script did not create ("real-1")');
    expect(await written()).toEqual(before);
    await db.query(`DELETE FROM device WHERE id = 'real-1'`);
  });

  it('puts the incomer directly under the site, so the site voltage and power factor charts have data', async () => {
    expect(
      await rows(`SELECT parent_id, is_total FROM app.hierarchy_node WHERE device_id = 'dm-01'`),
    ).toEqual([{ parent_id: 'site', is_total: true }]);
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const to = Date.parse(END);
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/trends?series=node:site:v_ln_avg,node:site:pf_total&from=${new Date(to - 60 * MIN).toISOString()}&to=${END}`,
    });
    expect(res.statusCode).toBe(200);
    const { series } = res.json() as {
      series: { deviceId: string; error?: string; points: { avg: number | null }[] }[];
    };
    expect(series.map((s) => [s.deviceId, s.error])).toEqual([
      ['dm-01', undefined],
      ['dm-01', undefined],
    ]);
    for (const s of series) expect(s.points.filter((p) => p.avg !== null)).toHaveLength(60);
  });

  // Data Health counts a meter from when it was turned on: the story's meters must be on for the whole history.
  it('shows the communication gap of the day before in Data Health', async () => {
    const day = (ms: number) => new Date(ms + 5 * 60 * MIN).toISOString().slice(0, 10);
    const res = await app!.inject({
      method: 'GET',
      url: `/api/v1/data-health?siteId=demo-plant&from=${day(Date.parse(END) - DAY)}T00:00:00%2B05:00&to=${day(Date.parse(END))}T00:00:00%2B05:00`,
    });
    expect(res.statusCode).toBe(200);
    const { devices } = res.json() as { devices: { id: string; pct: number }[] };
    const pct = new Map(devices.map((d) => [d.id, d.pct]));
    expect(pct.get('dm-02')).toBeGreaterThan(99);
    // 3 h 20 min of the 24 hours are missing
    expect(pct.get('dm-04')).toBeGreaterThan(80);
    expect(pct.get('dm-04')).toBeLessThan(90);
  });

  // Real plants have a supply and a transformer between the site and the incomer. The demo no longer has that shape,
  // so it is kept here: the site's power must still be read from the incomer.
  it('still reads the site power when the incomer is under a supply and a transformer', async () => {
    const current = (
      await app!.inject({ method: 'GET', url: '/api/v1/hierarchy?siteId=demo-plant' })
    ).json() as {
      siteId: string;
      revision: number;
      nodes: { id: string; parentId: string | null }[];
    };
    const nodes = current.nodes.map((n) =>
      n.parentId === 'site' ? { ...n, parentId: 'xfmr' } : n,
    );
    const put = await app!.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy?siteId=demo-plant',
      headers: { 'if-match': String(current.revision) },
      payload: {
        siteId: 'demo-plant',
        nodes: [
          ...nodes,
          { id: 'utility', parentId: 'site', kind: 'supply', name: 'Utility' },
          { id: 'xfmr', parentId: 'utility', kind: 'transformer', name: 'Transformer' },
        ],
      },
    });
    expect(put.statusCode).toBe(200);
    const res = await app!.inject({
      method: 'GET',
      url: `/api/v1/trends?series=node:site:p_total&from=${new Date(Date.parse(END) - 60 * MIN).toISOString()}&to=${END}`,
    });
    const { series } = res.json() as { series: { deviceId: string; points: unknown[] }[] };
    expect(series[0]!.deviceId).toBe('dm-01');
    expect(series[0]!.points).toHaveLength(60);
  });
});
