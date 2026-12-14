/**
 * Demand / MDI reads per-bucket peaks in one query (`StatsService.bucketMax`, port `bucketPeaks`). On seeded data
 * (PostgreSQL / Timescale; the history database has no other engine) the new read must equal, window by window, what
 * the old path (`StatsService.stats` once per window and device) returns, and the Demand / MDI report built on the
 * new port must equal the report built on the old per-bucket path, including the retired-meter rules.
 *
 * Seeded (Asia/Karachi day 2025-03-10 = 2025-03-09T19:00Z, five days of sample_1m):
 *   dm-a  p_dmd_present (kW) with: a gap hour (no rows), a tie on the maximum inside an hour and across two hours,
 *         a value exactly on an hour boundary, a quality-bad row (n_good 0) with a huge value, and a whole day
 *         without data; p_dmd_peak (W) as the fallback key.
 *   dm-b  p_dmd_peak and p_total only, p_total in MW (unit conversion).
 *   dm-c  a counter only (no analog demand tag).
 *   dm-r  a retired (disabled) meter with data.
 */
import { NotFoundException } from '@nestjs/common';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, type ReportParams } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { COST_DEMAND_KEYS } from '../src/cost/cost.service';
import { STATS_MINUTE_SPAN_MS, StatsService } from '../src/history/stats.service';
import { ReportPortsService } from '../src/reports/report-ports.service';
import { demandMdiTemplate } from '../src/reports/templates/demand-mdi';
import type { PortStatEntry, ReportDataPorts } from '../src/reports/templates/report-scope';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const D0 = Date.parse('2025-03-09T19:00:00Z'); // 2025-03-10 00:00 PKT
const H = 3_600_000;
const DAY = 24 * H;
const KEYS = [...COST_DEMAND_KEYS];

describe('Demand / MDI per-bucket peaks e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let stats: StatsService;
  let ports: ReportPortsService;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(
        `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
      );
      await c.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled) VALUES
           ('dm-a', 's1', 'Demand A', 'generic', 31, 'tcp1', true),
           ('dm-b', 's1', 'Demand B', 'generic', 32, 'tcp1', true),
           ('dm-c', 's1', 'Demand C', 'generic', 33, 'tcp1', true),
           ('dm-r', 's1', 'Demand R', 'generic', 34, 'tcp1', true)`,
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES
           ('dm-a', 'p_dmd_present', 'kW', false), ('dm-a', 'p_dmd_peak', 'W', false),
           ('dm-b', 'p_dmd_peak', 'W', false), ('dm-b', 'p_total', 'MW', false),
           ('dm-c', 'e_act_del', 'Wh', true),
           ('dm-r', 'p_dmd_present', 'kW', false)`,
      );
      const t0 = `TIMESTAMPTZ '${new Date(D0).toISOString()}'`;
      // 5 days of minutes. A varied but deterministic value, so no accidental ties.
      await c.query(
        `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
         SELECT ${t0} + i * INTERVAL '1 minute', t.id,
                100 + ((i * 37 + t.id * 11) % 211), 90 + ((i * 37 + t.id * 11) % 211),
                100.5 + ((i * 37 + t.id * 11) % 211), 6, 6, 0
           FROM generate_series(0, 5 * 1440 - 1) i, tag t
          WHERE t.key IN ('p_dmd_present', 'p_dmd_peak', 'p_total')`,
      );
      const setMax = (device: string, key: string, minute: number, max: number, nGood = 6) =>
        c.query(
          `UPDATE sample_1m s SET max = CASE WHEN $5::integer = 0 THEN NULL ELSE $4::double precision END,
                              avg = CASE WHEN $5::integer = 0 THEN NULL ELSE $4::double precision END,
                              min = CASE WHEN $5::integer = 0 THEN NULL ELSE $4::double precision END,
                              n_good = $5::integer
             FROM tag t WHERE s.tag_id = t.id AND t.device_id = $1 AND t.key = $2
              AND s.bucket = ${t0} + $3::integer * INTERVAL '1 minute'`,
          [device, key, minute, max, nGood],
        );
      const noData = (device: string, key: string, fromMin: number, toMin: number) =>
        c.query(
          `DELETE FROM sample_1m s USING tag t WHERE s.tag_id = t.id AND t.device_id = $1 AND t.key = $2
              AND s.bucket >= ${t0} + $3::integer * INTERVAL '1 minute'
              AND s.bucket < ${t0} + $4::integer * INTERVAL '1 minute'`,
          [device, key, fromMin, toMin],
        );
      // tie inside hour 4 of day 0: the earlier minute wins
      await setMax('dm-a', 'p_dmd_present', 245, 999);
      await setMax('dm-a', 'p_dmd_present', 250, 999);
      // exactly on the 02:00 boundary (minute 120) and just before it (119)
      await setMax('dm-a', 'p_dmd_present', 119, 1400);
      await setMax('dm-a', 'p_dmd_present', 120, 1500);
      // a row with no good sample (null max by the table's check) is ignored
      await setMax('dm-a', 'p_dmd_present', 130, 5000, 0);
      // a gap hour (03:00 to 04:00) and a whole day (day 3) without data
      await noData('dm-a', 'p_dmd_present', 180, 240);
      await noData('dm-a', 'p_dmd_present', 3 * 1440, 4 * 1440);
      // tie across two hours of day 2 (long windows read hours, the minute is refined from sample_1m)
      await setMax('dm-a', 'p_dmd_present', 2880 + 600, 998);
      await setMax('dm-a', 'p_dmd_present', 2880 + 900, 998);
      // tie inside ONE hour (day 1, 21:30 and 21:50) that is the maximum of a long window: the earlier minute wins
      await setMax('dm-a', 'p_dmd_present', 1440 + 1290, 998.5);
      await setMax('dm-a', 'p_dmd_present', 1440 + 1310, 998.5);
      // dm-b: the fallback key carries the data of one hour only in the daytime of day 2
      await noData('dm-b', 'p_dmd_peak', 0, 2 * 1440);
      await c.query(
        `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
      );
      await c.query(
        `CALL refresh_continuous_aggregate('sample_1h', '2025-03-01T00:00:00Z'::timestamptz, '2025-03-20T00:00:00Z'::timestamptz)`,
      );
      await c.query('ANALYZE');
    } finally {
      await c.end();
    }
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    stats = app.get(StatsService);
    ports = app.get(ReportPortsService);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  /** What `stats` reports, as the demand report reads it (entries with an error carry no value). */
  const oldCell = async (d: string, from: Date, to: Date): Promise<PortStatEntry[]> => {
    try {
      const r = await stats.stats(d, KEYS, from, to);
      return r.stats
        .filter((e) => !e.error)
        .map((e) => ({ key: e.key, unit: e.unit, max: e.max, maxAt: e.maxAt }));
    } catch (e) {
      if (e instanceof NotFoundException) return []; // device not found
      throw e;
    }
  };

  const windowSets: Record<string, { from: Date; to: Date }[]> = {
    // 1-minute path: 24 hourly windows of day 0, then the half hours around the boundary
    'hourly, day 0': Array.from({ length: 24 }, (_, i) => ({
      from: new Date(D0 + i * H),
      to: new Date(D0 + (i + 1) * H),
    })),
    'hourly, all five days (120 windows)': Array.from({ length: 120 }, (_, i) => ({
      from: new Date(D0 + i * H),
      to: new Date(D0 + (i + 1) * H),
    })),
    daily: Array.from({ length: 5 }, (_, i) => ({
      from: new Date(D0 + i * DAY),
      to: new Date(D0 + (i + 1) * DAY),
    })),
    // hour path (more than two days): the minute of the maximum is refined from sample_1m
    'long windows (hour path), partial first hour': [
      { from: new Date(D0), to: new Date(D0 + 3 * DAY) },
      { from: new Date(D0 + 30 * 60_000), to: new Date(D0 + 3 * DAY + 45 * 60_000) },
      { from: new Date(D0 + DAY), to: new Date(D0 + 5 * DAY) },
      { from: new Date(D0 + 3 * DAY), to: new Date(D0 + 6 * DAY + 1) },
    ],
    // exactly the span that still reads sample_1m (<=), and one millisecond more (sample_1h)
    'exactly two days, and two days plus 1 ms': [
      { from: new Date(D0 + H), to: new Date(D0 + H + STATS_MINUTE_SPAN_MS) },
      { from: new Date(D0 + H), to: new Date(D0 + H + STATS_MINUTE_SPAN_MS + 1) },
      { from: new Date(D0 + DAY + 30 * 60_000), to: new Date(D0 + 3 * DAY + 30 * 60_000) },
      // starts mid-hour: sample_1m ignores the 1500 at 02:00, sample_1h would include the whole hour
      { from: new Date(D0 + 150 * 60_000), to: new Date(D0 + 150 * 60_000 + STATS_MINUTE_SPAN_MS) },
      {
        from: new Date(D0 + 150 * 60_000),
        to: new Date(D0 + 150 * 60_000 + STATS_MINUTE_SPAN_MS + 1),
      },
    ],
    // ONE window on the hour path that starts mid-hour with the maximum in the partial first hour (02:00, before
    // the start): the read must begin at the hour that contains `from`, not at `from`
    'single window, mid-hour start, maximum in the partial first hour': [
      {
        from: new Date(D0 + 150 * 60_000),
        to: new Date(D0 + 150 * 60_000 + STATS_MINUTE_SPAN_MS + 1),
      },
    ],
    // hour path where the maximum is a tie inside one hour: the earliest minute of that hour
    'long window, in-hour tie is the maximum': [
      { from: new Date(D0 + DAY + 20 * H), to: new Date(D0 + DAY + 20 * H + 3 * DAY) },
    ],
    'mixed, a window before any data and one after': [
      { from: new Date(D0 - 10 * DAY), to: new Date(D0 - 9 * DAY) },
      { from: new Date(D0 + 1 * H), to: new Date(D0 + 2 * H) },
      { from: new Date(D0 + 20 * DAY), to: new Date(D0 + 21 * DAY) },
      { from: new Date(D0), to: new Date(D0 + 4 * DAY) },
    ],
  };
  const DEVICES = ['dm-a', 'dm-b', 'dm-c', 'dm-r', 'dm-ghost'];

  it.each(Object.keys(windowSets))(
    'bucketMax equals the per-window stats path: %s',
    async (name) => {
      const windows = windowSets[name]!;
      const got = await stats.bucketMax(DEVICES, KEYS, windows);
      expect(got).toHaveLength(DEVICES.length);
      for (const [di, d] of DEVICES.entries()) {
        for (const [wi, w] of windows.entries()) {
          const want = await oldCell(d, w.from, w.to);
          // keys without a row in the window: the old path reports null / null, so does the new one
          const norm = (xs: PortStatEntry[]) => [...xs].sort((a, b) => a.key.localeCompare(b.key));
          expect({ d, wi, cell: norm(got[di]![wi]!) }).toEqual({ d, wi, cell: norm(want) });
        }
      }
    },
  );

  it('covers the seeded edge cases (so the equality above is not vacuous)', async () => {
    const hourly = windowSets['hourly, day 0']!;
    const [a] = await stats.bucketMax(['dm-a'], KEYS, hourly);
    const present = (i: number) => a![i]!.find((e) => e.key === 'p_dmd_present')!;
    // tie: minute 245 (04:05), not 250
    expect(present(4).max).toBe(999);
    expect(present(4).maxAt).toBe(new Date(D0 + 245 * 60_000).toISOString());
    // boundary: 02:00 belongs to the window that starts at 02:00, 01:59 to the one before
    expect(present(1).max).toBe(1400);
    expect(present(1).maxAt).toBe(new Date(D0 + 119 * 60_000).toISOString());
    expect(present(2).max).toBe(1500);
    expect(present(2).maxAt).toBe(new Date(D0 + 120 * 60_000).toISOString());
    // the n_good = 0 row (5000) is ignored
    expect(present(2).max).not.toBe(5000);
    // the gap hour has no data: null, never 0
    expect(present(3).max).toBeNull();
    expect(present(3).maxAt).toBeNull();
    // tie across hours on the hour path: the earlier hour, refined to its minute
    const [b] = await stats.bucketMax(['dm-a'], KEYS, [
      { from: new Date(D0 + 2 * DAY), to: new Date(D0 + 5 * DAY) },
    ]);
    const day1 = b![0]!.find((e) => e.key === 'p_dmd_present')!;
    expect(day1.max).toBe(998);
    expect(day1.maxAt).toBe(new Date(D0 + (2880 + 600) * 60_000).toISOString());
    const [m] = await stats.bucketMax(
      ['dm-a'],
      KEYS,
      windowSets['single window, mid-hour start, maximum in the partial first hour']!,
    );
    const mid = m![0]!.find((e) => e.key === 'p_dmd_present')!;
    expect(mid.max).toBe(1500);
    expect(mid.maxAt).toBe(new Date(D0 + 120 * 60_000).toISOString());
    // tie inside one hour that is the window maximum on the hour path: the earlier minute, not the later
    const [t] = await stats.bucketMax(
      ['dm-a'],
      KEYS,
      windowSets['long window, in-hour tie is the maximum']!,
    );
    const inHour = t![0]!.find((e) => e.key === 'p_dmd_present')!;
    expect(inHour.max).toBe(998.5);
    expect(inHour.maxAt).toBe(new Date(D0 + (1440 + 1290) * 60_000).toISOString());
    // a counter-only meter and an unknown meter have no analog entry
    const [, , c, , ghost] = await stats.bucketMax(DEVICES, KEYS, hourly);
    expect(c![0]).toEqual([]);
    expect(ghost![0]).toEqual([]);
  });

  // ------------------------------------------------------------------------------- the report itself

  const legacy = (): ReportDataPorts => {
    const l = Object.create(ports) as ReportPortsService;
    l.bucketPeaks = async (q, signal) =>
      Promise.all(
        q.deviceIds.map((d) =>
          Promise.all(
            q.windows.map(async (w) => {
              try {
                return (await ports.stats(d, q.keys, w.from, w.to, signal)).stats;
              } catch (e) {
                if (e instanceof NotFoundException) return []; // device not found
                throw e;
              }
            }),
          ),
        ),
      );
    return l;
  };

  const put = async (nodes: unknown[]) => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: { [CSRF_HEADER]: CSRF_VALUE, 'if-match': '0', 'content-type': 'application/json' },
      payload: JSON.stringify({ siteId: 's1', nodes }),
    });
    if (res.statusCode !== 200) throw new Error(`hierarchy ${res.statusCode}: ${res.body}`);
  };

  it('the Demand / MDI report is identical on the new port and on the per-bucket stats path', async () => {
    await put([
      { id: 'plant', parentId: null, kind: 'site', name: 'Plant' },
      { id: 'ma', parentId: 'plant', kind: 'meter', name: 'Demand A', deviceId: 'dm-a' },
      { id: 'mb', parentId: 'plant', kind: 'meter', name: 'Demand B', deviceId: 'dm-b' },
      { id: 'mr', parentId: 'plant', kind: 'meter', name: 'Demand R', deviceId: 'dm-r' },
    ]);
    // retire dm-r after it was placed (a placed retired meter is never counted in a total)
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    await c.query(`UPDATE device SET enabled = false WHERE id = 'dm-r'`);
    await c.end();

    const base = {
      template: 'demand_mdi',
      period: 'custom',
      compare: false,
      includeQuality: true,
      options: {},
    } as const;
    const siteIso = (ms: number) => new Date(ms).toISOString();
    const cases: Partial<ReportParams>[] = [
      { sources: [], from: siteIso(D0), to: siteIso(D0 + 5 * DAY), rollup: 'hour' },
      { sources: [], from: siteIso(D0), to: siteIso(D0 + 5 * DAY), rollup: 'day' },
      { sources: [], from: siteIso(D0), to: siteIso(D0 + 5 * DAY), rollup: 'month' },
      {
        sources: [{ kind: 'device', id: 'dm-a' }],
        from: siteIso(D0),
        to: siteIso(D0 + 5 * DAY),
        rollup: 'hour',
      },
      {
        sources: [{ kind: 'device', id: 'dm-r' }],
        from: siteIso(D0),
        to: siteIso(D0 + 5 * DAY),
        rollup: 'day',
      },
      {
        sources: [
          { kind: 'device', id: 'dm-a' },
          { kind: 'device', id: 'dm-r' },
        ],
        from: siteIso(D0 + 30 * 60_000),
        to: siteIso(D0 + 4 * DAY + 45 * 60_000),
        rollup: 'day',
      },
    ];
    const tpl = demandMdiTemplate();
    const signal = new AbortController().signal;
    for (const [i, over] of cases.entries()) {
      const p = { ...base, ...over } as ReportParams;
      const next = await tpl.build(ports, p, signal);
      const old = await tpl.build(legacy(), p, signal);
      // generatedAt is the wall clock, read at build time
      expect({ i, m: { ...next, generatedAt: '' } }).toEqual({ i, m: { ...old, generatedAt: '' } });
      expect(next.table.rows.some((r) => r[1] !== null)).toBe(true);
    }
    // the retired meter is not in the site total (a total of dm-a + dm-b only)
    const total = await tpl.build(ports, { ...base, ...cases[0] } as ReportParams, signal);
    const aOnly = await tpl.build(
      ports,
      { ...base, ...cases[0], sources: [{ kind: 'device', id: 'dm-a' }] } as ReportParams,
      signal,
    );
    expect(total.table.rows.length).toBe(aOnly.table.rows.length);
    expect(total.notes.join(' ')).not.toContain('dm-r');
  }, 120_000);
});
