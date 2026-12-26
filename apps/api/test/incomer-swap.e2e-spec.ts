import { randomBytes } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  CSRF_HEADER,
  CSRF_VALUE,
  INCOMER_MISSING_FIX,
  SESSION_COOKIE,
  fromFeedersNote,
  isNoMoneyNote,
  noMoneyNote,
  type ReportParams,
} from '@qtech-ems/contracts';
import { Client } from 'pg';
import { AlarmEngineService } from '../src/alarms/alarm-engine.service';
import { ScopeResolver } from '../src/alarms/scope-resolver';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { createApp } from '../src/app.factory';
import { hashToken } from '../src/auth/auth.service';
import { BillingService } from '../src/billing/billing.service';
import { ReportPortsService } from '../src/reports/report-ports.service';
import { co2Template } from '../src/reports/templates/co2';
import { demandMdiTemplate } from '../src/reports/templates/demand-mdi';
import { energyUsageTemplate } from '../src/reports/templates/energy-usage';
import { powerFactorTemplate } from '../src/reports/templates/power-factor';
import { StatsService } from '../src/history/stats.service';
import { LiveRelayService } from '../src/live/live-relay.service';
import { Fixture, createFixture } from './db-fixture';
import { setRates } from './tariff-save';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/** Loads in kW. The plant draws 120 kW all the time; the two feeders see 96 of it. */
const KW = { main: 120, newm: 120, f1: 60, f2: 36 } as const;
const t = (time: string) => `2026-11-10T${time}:00.000Z`;
/** The old incomer comes out at 02:00 and the new one reads from then. */
const SWAP = t('02:00');

type Shape = 'beside' | 'below';
type N = Record<string, unknown>;
const node = (id: string, parentId: string | null, kind: string, extra: N = {}): N => ({
  id,
  parentId,
  kind,
  name: id,
  ...extra,
});
const meter = (id: string, parentId: string, isTotal = false): N =>
  node(id, parentId, 'meter', { deviceId: id, isTotal });

/** The tree. `incomers`: the incomer meters placed, with their Total mark. */
function treeOf(shape: Shape, incomers: [string, boolean][]): N[] {
  if (shape === 'beside') {
    return [
      node('root', null, 'site'),
      ...incomers.map(([id, total]) => meter(id, 'root', total)),
      meter('f1', 'root'),
      meter('f2', 'root'),
    ];
  }
  return [
    node('root', null, 'site'),
    node('sup', 'root', 'supply', { supplyType: 'utility' }),
    node('tr', 'sup', 'transformer'),
    ...incomers.map(([id, total]) => meter(id, 'tr', total)),
    node('fa', 'tr', 'feeder'),
    meter('f1', 'fa', true),
    node('fb', 'tr', 'feeder'),
    meter('f2', 'fb', true),
  ];
}

interface State {
  key: string;
  incomers: [string, boolean][];
  oldOut: 'no' | 'undated' | 'dated';
  link?: boolean;
  /** A feeder (not an incomer) retired at the swap. */
  feederOut?: boolean;
  /** Which incomer is running "now", for the live demand. */
  running: 'main' | 'newm' | 'none';
}

const STATES: State[] = [
  { key: '1 old pulled, still enabled', incomers: [['main', true]], oldOut: 'no', running: 'main' },
  { key: '2a out, no date', incomers: [['main', true]], oldOut: 'undated', running: 'none' },
  { key: '2b out, dated', incomers: [['main', true]], oldOut: 'dated', running: 'none' },
  {
    key: '3a new beside, not Total, no date',
    incomers: [
      ['main', true],
      ['newm', false],
    ],
    oldOut: 'undated',
    running: 'newm',
  },
  {
    key: '3b new beside, not Total, dated',
    incomers: [
      ['main', true],
      ['newm', false],
    ],
    oldOut: 'dated',
    running: 'newm',
  },
  {
    key: '3c old unticked, new Total, no date',
    incomers: [
      ['main', false],
      ['newm', true],
    ],
    oldOut: 'undated',
    running: 'newm',
  },
  {
    key: '3d old unticked, new Total, dated',
    incomers: [
      ['main', false],
      ['newm', true],
    ],
    oldOut: 'dated',
    running: 'newm',
  },
  {
    key: '4a saved (link, as R5-6 writes it)',
    incomers: [['newm', true]],
    oldOut: 'dated',
    link: true,
    running: 'newm',
  },
  {
    key: '4b by hand: old node deleted, new Total',
    incomers: [['newm', true]],
    oldOut: 'dated',
    running: 'newm',
  },
  // not an incomer: as before the repair
  {
    key: '5 feeder f2 retired, incomer in place',
    incomers: [['main', true]],
    oldOut: 'no',
    feederOut: true,
    running: 'main',
  },
];

const PINS: Record<string, string[]> = {
  'beside | 1 old pulled, still enabled': [
    'live: main = 120',
    'demand: main 120 then - []',
    'after: node -/192/- | balance main -/192/- | cost - kWh, MDI - | says [partial-comm-lost no-energy no-demand-reading]',
    'all: node 240/384/- | balance main 240/384/48 | cost 240 kWh, MDI 120 | says [partial-comm-lost]',
  ],
  'beside | 2a out, no date': [
    'live:  = -',
    'demand: - - then - [no-total]',
    'after: node 192/-/- | balance - -/192/- | cost - kWh, MDI - | says [root: from feeders, incomer missing. root: from feeders, incomer missing. no-total root: incomer missing, so no cost or maximum demand is given.]',
    'all: node 384/-/- | balance - -/384/- | cost - kWh, MDI - | says [root: from feeders, incomer missing. root: from feeders, incomer missing. no-total root: incomer missing, so no cost or maximum demand is given.]',
  ],
  'beside | 2b out, dated': [
    'live:  = -',
    'demand: main 120 then - [no-total]',
    'after: node 192/-/- | balance - -/192/- | cost - kWh, MDI - | says [root: from feeders, incomer missing. root: from feeders, incomer missing. no-total root: incomer missing, so no cost or maximum demand is given.]',
    'all: node 240/384/-144 | balance main 240/384/48 | cost 240 kWh, MDI 120 | says [stopped-note stopped-note stopped-note root: incomer missing from 10 Nov 07:00, so no cost or maximum demand is given from then on.]',
  ],
  'beside | 3a new beside, not Total, no date': [
    'live:  = -',
    'demand: - - then - [no-total]',
    'after: node 432/-/- | balance - -/432/- | cost - kWh, MDI - | says [root: from feeders, incomer missing. root: from feeders, incomer missing. no-total root: incomer missing, so no cost or maximum demand is given.]',
    'all: node 624/-/- | balance - -/624/- | cost - kWh, MDI - | says [root: from feeders, incomer missing. root: from feeders, incomer missing. no-total root: incomer missing, so no cost or maximum demand is given.]',
  ],
  'beside | 3b new beside, not Total, dated': [
    'live:  = -',
    'demand: main 120 then - [no-total]',
    'after: node 432/-/- | balance - -/432/- | cost - kWh, MDI - | says [root: from feeders, incomer missing. root: from feeders, incomer missing. no-total root: incomer missing, so no cost or maximum demand is given.]',
    'all: node 240/624/-384 | balance main 240/624/48 | cost 240 kWh, MDI 120 | says [stopped-note stopped-note stopped-note root: incomer missing from 10 Nov 07:00, so no cost or maximum demand is given from then on.]',
  ],
  'beside | 3c old unticked, new Total, no date': [
    'live: newm = 120',
    'demand: newm - then 120 []',
    'after: node 240/192/48 | balance newm 240/192/48 | cost 240 kWh, MDI 120 | says []',
    'all: node 240/384/-144 | balance newm 240/384/48 | cost 240 kWh, MDI 120 | says []',
  ],
  'beside | 3d old unticked, new Total, dated': [
    'live: newm = 120',
    'demand: newm - then 120 []',
    'after: node 240/192/48 | balance newm 240/192/48 | cost 240 kWh, MDI 120 | says []',
    'all: node 240/624/-384 | balance newm 240/624/48 | cost 240 kWh, MDI 120 | says []',
  ],
  'beside | 4a saved (link, as R5-6 writes it)': [
    'live: newm = 120',
    'demand: main+newm 120 then 120 []',
    'after: node 240/192/48 | balance newm 240/192/48 | cost 240 kWh, MDI 120 | says []',
    // screens and cost follow the saved change (old 240 + new 240 = 480)
    'all: node 480/384/96 | balance newm 480/384/96 | cost 480 kWh, MDI 120 | says []',
  ],
  'beside | 4b by hand: old node deleted, new Total': [
    'live: newm = 120',
    'demand: newm - then 120 []',
    'after: node 240/192/48 | balance newm 240/192/48 | cost 240 kWh, MDI 120 | says []',
    'all: node 240/384/-144 | balance newm 240/384/48 | cost 240 kWh, MDI 120 | says []',
  ],
  'beside | 5 feeder f2 retired, incomer in place': [
    'live: main = 120',
    'demand: main 120 then - []',
    'after: node -/120/- | balance main -/120/- | cost - kWh, MDI - | says [partial-comm-lost no-energy no-demand-reading]',
    'all: node 240/312/- | balance main 240/312/48 | cost 240 kWh, MDI 120 | says [partial-comm-lost]',
  ],
  'below | 1 old pulled, still enabled': [
    'live: main = 120',
    'demand: main 120 then - []',
    'after: node -/192/- | balance main -/192/- | cost - kWh, MDI - | says [partial-comm-lost no-energy no-demand-reading]',
    'all: node 240/384/- | balance main 240/384/48 | cost 240 kWh, MDI 120 | says [partial-comm-lost]',
  ],
  'below | 2a out, no date': [
    'live:  = -',
    'demand: - - then - [no-total]',
    'after: node 192/-/- | balance - -/192/- | cost - kWh, MDI - | says [tr: from feeders, incomer missing. tr: from feeders, incomer missing. no-total tr: incomer missing, so no cost or maximum demand is given.]',
    'all: node 384/-/- | balance - -/384/- | cost - kWh, MDI - | says [tr: from feeders, incomer missing. tr: from feeders, incomer missing. no-total tr: incomer missing, so no cost or maximum demand is given.]',
  ],
  'below | 2b out, dated': [
    'live:  = -',
    'demand: main 120 then - [no-total]',
    'after: node 192/-/- | balance - -/192/- | cost - kWh, MDI - | says [tr: from feeders, incomer missing. tr: from feeders, incomer missing. no-total tr: incomer missing, so no cost or maximum demand is given.]',
    'all: node 240/384/-144 | balance main 240/384/48 | cost 240 kWh, MDI 120 | says [stopped-note stopped-note stopped-note tr: incomer missing from 10 Nov 07:00, so no cost or maximum demand is given from then on.]',
  ],
  'below | 3a new beside, not Total, no date': [
    'live:  = -',
    'demand: - - then - [no-total]',
    'after: node 432/-/- | balance - -/432/- | cost - kWh, MDI - | says [tr: from feeders, incomer missing. tr: from feeders, incomer missing. no-total tr: incomer missing, so no cost or maximum demand is given.]',
    'all: node 624/-/- | balance - -/624/- | cost - kWh, MDI - | says [tr: from feeders, incomer missing. tr: from feeders, incomer missing. no-total tr: incomer missing, so no cost or maximum demand is given.]',
  ],
  'below | 3b new beside, not Total, dated': [
    'live:  = -',
    'demand: main 120 then - [no-total]',
    'after: node 432/-/- | balance - -/432/- | cost - kWh, MDI - | says [tr: from feeders, incomer missing. tr: from feeders, incomer missing. no-total tr: incomer missing, so no cost or maximum demand is given.]',
    'all: node 240/624/-384 | balance main 240/624/48 | cost 240 kWh, MDI 120 | says [stopped-note stopped-note stopped-note tr: incomer missing from 10 Nov 07:00, so no cost or maximum demand is given from then on.]',
  ],
  'below | 3c old unticked, new Total, no date': [
    'live: newm = 120',
    'demand: newm - then 120 []',
    'after: node 240/192/48 | balance newm 240/192/48 | cost 240 kWh, MDI 120 | says []',
    'all: node 240/384/-144 | balance newm 240/384/48 | cost 240 kWh, MDI 120 | says []',
  ],
  'below | 3d old unticked, new Total, dated': [
    'live: newm = 120',
    'demand: newm - then 120 []',
    'after: node 240/192/48 | balance newm 240/192/48 | cost 240 kWh, MDI 120 | says []',
    'all: node 240/624/-384 | balance newm 240/624/48 | cost 240 kWh, MDI 120 | says []',
  ],
  'below | 4a saved (link, as R5-6 writes it)': [
    'live: newm = 120',
    'demand: main+newm 120 then 120 []',
    'after: node 240/192/48 | balance newm 240/192/48 | cost 240 kWh, MDI 120 | says []',
    // screens and cost follow the saved change (old 240 + new 240 = 480)
    'all: node 480/384/96 | balance newm 480/384/96 | cost 480 kWh, MDI 120 | says []',
  ],
  'below | 4b by hand: old node deleted, new Total': [
    'live: newm = 120',
    'demand: newm - then 120 []',
    'after: node 240/192/48 | balance newm 240/192/48 | cost 240 kWh, MDI 120 | says []',
    'all: node 240/384/-144 | balance newm 240/384/48 | cost 240 kWh, MDI 120 | says []',
  ],
  'below | 5 feeder f2 retired, incomer in place': [
    'live: main = 120',
    'demand: main 120 then - []',
    'after: node -/120/- | balance main -/120/- | cost - kWh, MDI - | says [child "fb" has no meter below it partial-comm-lost no-energy no-demand-reading]',
    'all: node 240/312/- | balance main 240/312/48 | cost 240 kWh, MDI 120 | says [partial-comm-lost]',
  ],
  'same ID': [
    'live: main = 120',
    'demand: main 120 then 120 []',
    'after: node 238/192/46 | balance main 238/192/46 | cost 238 kWh, MDI 120 | says [incomplete]',
    'all: node 478/384/94 | balance main 478/384/94 | cost 478 kWh, MDI 120 | says [incomplete]',
  ],
};

describe('A0: a site incomer taken out and replaced (F-11, design R5-5 point 5)', () => {
  jest.setTimeout(600_000);
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let db: Client;
  let host: AlarmEngineService;
  let relay: LiveRelayService;
  let token = '';
  const clock = { t: Date.now() };

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    await db.query(
      `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    await db.query(`INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled) VALUES
      ('main', 's1', 'main', 'generic', 1, 'tcp1', true), ('newm', 's1', 'newm', 'generic', 2, 'tcp1', true),
      ('f1', 's1', 'f1', 'generic', 3, 'tcp1', true), ('f2', 's1', 'f2', 'generic', 4, 'tcp1', true)`);
    await db.query(`INSERT INTO tag (device_id, key, unit, is_counter)
      SELECT d.id, k.key, k.unit, k.counter FROM device d
      CROSS JOIN (VALUES ('e_act_del', 'Wh', true), ('p_dmd_present', 'kW', false)) k(key, unit, counter)`);
    for (const [id, kw] of Object.entries(KW)) {
      // main reads 00:00 to 02:00, the new meter 02:00 to 04:00, the feeders all four hours
      const [from, minutes] =
        id === 'main' ? ['00:00', 120] : id === 'newm' ? ['02:00', 120] : ['00:00', 240];
      await db.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT $1::timestamptz + i * INTERVAL '1 minute', t.id, 1000000 + i * $3::int, 0
           FROM generate_series(0, $4::int) i, tag t WHERE t.device_id = $2 AND t.is_counter`,
        [t(from as string), id, (kw * 1000) / 60, minutes],
      );
      await db.query(
        `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
         SELECT $1::timestamptz + i * INTERVAL '1 minute', t.id, $3, $3, $3, 1, 1, 0
           FROM generate_series(0, $4::int - 1) i, tag t WHERE t.device_id = $2 AND t.key = 'p_dmd_present'`,
        [t(from as string), id, kw, minutes],
      );
    }
    await db.query(
      `SELECT ems_compute_energy('2026-11-09T00:00:00Z'::timestamptz, '2026-11-12T00:00:00Z'::timestamptz)`,
    );
    for (const cagg of ['energy_1h', 'energy_1d', 'sample_1h'])
      await db.query(`CALL refresh_continuous_aggregate('${cagg}', NULL, NULL)`);

    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      liveUrl: undefined,
      weatherEnabled: false,
      alarmEvalMs: 0,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const u = await app.get(UserRepository).create({
      username: 'u-admin',
      displayName: 'a',
      role: 'admin',
      passwordHash: '!',
    });
    token = randomBytes(32).toString('base64url');
    await app.get(SessionRepository).create({
      tokenHash: hashToken(token),
      userId: u.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      ip: null,
      userAgent: null,
    });
    await setRates((method, url, body) => call(method, url, body), {
      schemaVersion: 1,
      currency: 'PKR',
      peakWindows: [{ startHour: 18, endHour: 22 }],
      peakRatePerKwh: 41,
      offPeakRatePerKwh: 32,
      mdiRatePerKw: 1250,
      fixedChargePerMonth: 0,
    });
    host = app.get(AlarmEngineService);
    relay = app.get(LiveRelayService);
    await host.ready;
    host.now = () => clock.t;
  });

  afterAll(async () => {
    if (host) host.now = () => Date.now();
    await app?.close();
    await db?.end();
    await fixture?.drop();
  });

  const call = async (
    method: 'GET' | 'PUT' | 'POST',
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { [CSRF_HEADER]: CSRF_VALUE, cookie: `${SESSION_COOKIE}=${token}`, ...headers },
      ...(body === undefined ? {} : { payload: body as object }),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : null) as any };
  };
  const putTree = async (nodes: N[]) => {
    const now = await call('GET', '/hierarchy?siteId=s1');
    return call(
      'PUT',
      '/hierarchy',
      { siteId: 's1', nodes },
      { 'if-match': `${now.body.revision}` },
    );
  };

  async function setUp(shape: Shape, state: State) {
    await db.query('DELETE FROM app.meter_replacement');
    // what collector sync does when a meter leaves the collector's file, and undoes when it returns
    await db.query(`UPDATE device SET enabled = true`);
    // long in service: coverage is judged from here (a trigger sets the date when a meter is enabled)
    await db.query(`UPDATE device SET enabled_at = '2026-11-01T00:00:00Z'`);
    await db.query('DELETE FROM app.device_retirement');
    const saved = await putTree(treeOf(shape, state.incomers));
    expect([saved.status, saved.body.message]).toEqual([200, undefined]);
    if (state.oldOut !== 'no')
      await db.query(`UPDATE device SET enabled = false WHERE id = 'main'`);
    if (state.oldOut === 'dated')
      await db.query(
        `INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('main', $1)`,
        [SWAP],
      );
    if (state.feederOut) {
      await db.query(`UPDATE device SET enabled = false WHERE id = 'f2'`);
      await db.query(
        `INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('f2', $1)`,
        [SWAP],
      );
    }
    if (state.link)
      await db.query(
        `INSERT INTO app.meter_replacement (id, site_id, node_id, old_device_id, new_device_id, old_end_at, new_start_at)
         VALUES (gen_random_uuid(), 's1', 'newm', 'main', 'newm', $1, $1)`,
        [SWAP],
      );
    (app.get(StatsService) as unknown as { kept?: unknown }).kept = undefined;
    app.get(ScopeResolver).invalidate();
  }

  /** The default site demand rule, run by the real engine on live readings. */
  async function liveDemand(running: State['running']) {
    const resolver = app.get(ScopeResolver);
    const src = resolver.demandSources(await resolver.directory('s1'), null, undefined);
    const live = (id: string) =>
      id === 'f1' || id === 'f2' || id === running ? KW[id as keyof typeof KW] : null;
    const values = src.ids.map(live);
    return {
      sources: src.ids.join('+'),
      kw: values.length === 0 || values.includes(null) ? null : values.reduce((a, v) => a! + v!, 0),
    };
  }

  async function figures(shape: Shape, state: State) {
    await setUp(shape, state);
    const out: Record<string, unknown> = {};
    out.live = await liveDemand(state.running);

    const d = (await call('GET', `/demand?from=${t('00:00')}&to=${t('04:00')}&series=true`)).body;
    const at = (hhmm: string) =>
      d.series.find((p: { start: string }) => p.start === t(hhmm))?.kw ?? null;
    out.demand = {
      sources: d.sources.deviceIds.join('+'),
      before: at('01:00'),
      after: at('03:00'),
      warnings: d.warnings,
    };
    const windows = [
      ['after', t('02:00'), t('04:00')],
      ['all', t('00:00'), t('04:00')],
    ] as const;
    for (const [name, from, to] of windows) {
      const q = `from=${from}&to=${to}`;
      const e = (await call('GET', `/energy/nodes?siteId=s1&${q}&grain=hour`)).body;
      const root = e.nodes.find((n: { nodeId: string }) => n.nodeId === 'root');
      const b = await call('GET', `/nodes/root/energy-balance?siteId=s1&${q}&grain=hour`);
      const sum = (key: string) =>
        b.body.series?.some((p: Record<string, unknown>) => p[key] !== null)
          ? b.body.series.reduce((a: number, p: Record<string, number>) => a + (p[key] ?? 0), 0)
          : null;
      const c = (await call('GET', `/cost?${q}`)).body;
      out[name] = {
        node: {
          total: root.total,
          children: root.childrenTotal,
          unmetered: root.unmeteredTotal,
          basis: root.basis,
          missing: root.coverage?.missing,
          warnings: e.warnings,
        },
        balance: {
          status: b.status,
          incomer: b.body.incomer?.deviceIds?.join('+') ?? null,
          incomerKwh: sum('incomerKwh'),
          childrenKwh: sum('childrenKwh'),
          residualKwh: sum('residualKwh'),
          warnings: b.body.warnings,
        },
        cost: {
          kwh: c.offpeakKwh === null ? null : c.offpeakKwh + c.peakKwh,
          mdiKw: c.mdiPeakKw,
          warnings: c.warnings,
        },
      };
    }
    return out;
  }

  // What the plant really drew: 120 kW all along. So live 120, demand 120 before and after 02:00,
  // 02:00 to 04:00: 240 kWh (feeders 192, unmetered 48); 00:00 to 04:00: 480 kWh (384, 96). Cost the same kWh, MDI 120.
  // The pins are what the system gives. Screens keep the feeders' sum, with the note; cost, maximum demand and the
  // demand rule give nothing from the date the incomer is lost (owner decision 2026-12-26).
  const SHORT: [RegExp, string][] = [
    [/no [Tt]otal meter/, 'no-total'],
    [/using sum of children/, 'feeders-used'],
    [/partial: .*comm lost/, 'partial-comm-lost'],
    [/The total is partial/, 'partial'],
    [/No energy data/, 'no-energy'],
    [/No demand reading/, 'no-demand-reading'],
    [/Energy data is incomplete/, 'incomplete'],
    // once from the node energy, once from the balance, once from the cost
    [/^main was retired on 10 Nov 07:00; nothing is counted for it after that\.$/, 'stopped-note'],
    [/sum of the meter peaks/, 'mdi-sum-of-peaks'],
  ];
  // the "what to do" sentence is asserted in the contracts tests; the pins keep the note short
  const says = (list: string[]) =>
    list
      .map((w) => w.replace(` ${INCOMER_MISSING_FIX}`, ''))
      .map((w) => SHORT.find(([re]) => re.test(w))?.[1] ?? w)
      .join(' ');
  const r = (v: number | null) => (v === null ? '-' : String(Math.round(v * 1000) / 1000));

  /* eslint-disable @typescript-eslint/no-explicit-any */
  const lines = (f: any): string[] => {
    const win = (name: string, x: any) =>
      `${name}: node ${r(x.node.total)}/${r(x.node.children)}/${r(x.node.unmetered)}` +
      ` | balance ${x.balance.incomer ?? '-'} ${r(x.balance.incomerKwh)}/${r(x.balance.childrenKwh)}/${r(x.balance.residualKwh)}` +
      ` | cost ${r(x.cost.kwh)} kWh, MDI ${r(x.cost.mdiKw)}` +
      ` | says [${says([...x.node.warnings, ...x.balance.warnings, ...x.cost.warnings])}]`;
    return [
      `live: ${f.live.sources} = ${r(f.live.kw)}`,
      `demand: ${f.demand.sources || '-'} ${r(f.demand.before)} then ${r(f.demand.after)} [${says(f.demand.warnings)}]`,
      win('after', f.after),
      win('all', f.all),
    ];
  };
  /* eslint-enable @typescript-eslint/no-explicit-any */

  const check = (key: string, got: string[]) => {
    if (process.env.A0_OUT) appendFileSync(process.env.A0_OUT, `${JSON.stringify([key, got])}\n`);
    expect(got).toEqual(PINS[key]);
  };

  for (const shape of ['beside', 'below'] as const)
    for (const state of STATES)
      it(`${shape}: ${state.key}`, async () => {
        check(`${shape} | ${state.key}`, lines(await figures(shape, state)));
      });

  it('the tree refuses a second Total beside the old one, so the new meter goes in as a plain meter', async () => {
    for (const shape of ['beside', 'below'] as const) {
      await setUp(shape, STATES[0]!);
      const res = await putTree(
        treeOf(shape, [
          ['main', true],
          ['newm', true],
        ]),
      );
      expect(res.status).toBe(422);
      expect(JSON.stringify(res.body)).toContain('more than one total meter');
    }
  });

  /** The real engine with its seeded site demand rule. Contract 150 kW: the plant's true 120 kW is 80 %. */
  async function alarmAfter(shape: Shape, state: State) {
    await setUp(shape, state);
    await db.query('DELETE FROM app.alarm');
    await host.requestRebuild();
    for (let i = 0; i < 120; i++) {
      const devices = Object.fromEntries(
        ['f1', 'f2', state.running].map((id) => [
          id,
          {
            online: true,
            tags: {
              p_dmd_present: {
                value: KW[id as keyof typeof KW],
                quality: 'good',
                time: 'T',
                age_ms: 1,
              },
            },
          },
        ]),
      );
      relay.onMessage('snapshot', JSON.stringify({ devices }));
      clock.t += 10_000;
      await host.tick(clock.t);
      await host.flush();
    }
    return (
      await db.query(`SELECT kind, state, level, priority, last_value, detail FROM app.alarm`)
    ).rows;
  }

  const demandAlarms = (rows: { kind: string }[]) => rows.filter((r) => r.kind === 'demand_mdi');

  it('live demand rule: cannot be evaluated while an incomer is missing, so no false High alarm', async () => {
    const billing = app.get(BillingService);
    await setUp('beside', STATES[0]!);
    const [connection] = (await billing.get('s1')).connections;
    await billing.addLoad(
      's1',
      connection!.id,
      { revision: connection!.revision, startDate: null, kw: 150 },
      null,
    );
    const source = async () => {
      const resolver = app.get(ScopeResolver);
      return resolver.demandSources(await resolver.directory('s1'), null, undefined);
    };
    for (const shape of ['beside', 'below'] as const) {
      // true load 120 of 150 kW = 80 %: under the 90 % of the seeded rule
      expect(demandAlarms(await alarmAfter(shape, STATES[0]!))).toEqual([]);
      expect(await source()).toEqual({ ids: ['main'], mode: 'sum' });
      // out and dated, and the new incomer beside (before the repair: 216 kW = 144 %, a false alarm)
      for (const state of [STATES[2]!, STATES[4]!]) {
        const rows = await alarmAfter(shape, state);
        expect(demandAlarms(rows)).toEqual([]);
        // the rule says why it is not evaluated
        expect(rows).toContainEqual(
          expect.objectContaining({
            priority: 'info',
            detail: expect.objectContaining({ ruleName: 'Incomer "main" is disabled or retired' }),
          }),
        );
        expect(await source()).toEqual({
          ids: [],
          mode: 'sum',
          unresolved: 'incomer "main" is disabled or retired',
        });
      }
    }
  });

  it('live demand rule: a saved change of meter and it is evaluated again, old node left or not', async () => {
    const billing = app.get(BillingService);
    // a later start replaces the earlier load
    const contract = async (kw: number, startDate: string) => {
      const [connection] = (await billing.get('s1')).connections;
      await billing.addLoad(
        's1',
        connection!.id,
        { revision: connection!.revision, startDate, kw },
        null,
      );
    };
    const saved4a = STATES.find((s) => s.link)!;
    const stale: State = {
      key: 'stale tree',
      incomers: [
        ['main', true],
        ['newm', false],
      ],
      oldOut: 'dated',
      link: true,
      running: 'newm',
    };
    for (const [kw, startDate, raised] of [
      [150, '2026-01-01', false],
      [125, '2026-02-01', true],
    ] as const) {
      await contract(kw, startDate);
      // raised once only: the engine keeps the alarm, so a second case would find it already there
      for (const state of raised ? [stale] : [saved4a, stale]) {
        const rows = await alarmAfter('beside', state);
        const resolver = app.get(ScopeResolver);
        expect(resolver.demandSources(await resolver.directory('s1'), null, undefined)).toEqual({
          ids: ['newm'],
          mode: 'sum',
        });
        expect(JSON.stringify(rows)).not.toContain('is disabled or retired');
        // 120 of 125 kW is over the 90 % of the seeded rule
        expect([state.key, demandAlarms(rows).length > 0]).toEqual([state.key, raised]);
      }
    }
  });

  it('the reports get the same note, by site and by meter', async () => {
    await setUp('beside', STATES[2]!);
    const ports = app.get(ReportPortsService);
    const q = {
      siteId: 's1',
      from: new Date(t('00:00')),
      to: new Date(t('04:00')),
      grain: 'hour' as const,
    };
    const signal = new AbortController().signal;
    const note = 'main was retired on 10 Nov 07:00; nothing is counted for it after that.';
    expect((await ports.nodeEnergy({ ...q, tagKey: 'e_act_del' }, signal)).warnings).toEqual([
      note,
    ]);
    expect((await ports.deviceEnergy({ ...q, deviceId: 'main' }, signal)).warnings).toEqual([note]);
    expect((await ports.deviceEnergy({ ...q, deviceId: 'f1' }, signal)).warnings).toEqual([]);
  });

  it('the reports: kWh from the feeders with the note, maximum demand a dash', async () => {
    await setUp('beside', STATES[1]!);
    const ports = app.get(ReportPortsService);
    const signal = new AbortController().signal;
    const params = {
      siteId: 's1',
      sources: [],
      period: 'custom',
      from: t('02:00'),
      to: t('04:00'),
      rollup: 'hour',
      includeQuality: true,
    } as unknown as ReportParams;
    const energy = await energyUsageTemplate().build(ports, params, signal);
    expect(energy.notes).toContain(fromFeedersNote('root'));
    const co2 = await co2Template.build(ports, params, signal);
    expect(co2.notes).toContain(fromFeedersNote('root'));
    const mdi = await demandMdiTemplate().build(ports, params, signal);
    expect(mdi.kpis[0]!.value).toBe('—');
    expect(mdi.table.rows).toEqual([]);
    expect(mdi.notes).toContain(noMoneyNote('root', null, 'Asia/Karachi', 'maximum demand'));
  });

  it('two areas: only the one whose Total is out gives a dash; one that never had a Total is as before', async () => {
    const q = `from=${t('00:00')}&to=${t('04:00')}`;
    const cost = async (nodeIds?: string) =>
      (await call('GET', `/cost?${q}${nodeIds ? `&nodeIds=${nodeIds}` : ''}`)).body;
    await setUp('beside', STATES[0]!);
    const saved = await putTree([
      node('root', null, 'site'),
      node('one', 'root', 'area'),
      meter('main', 'one', true),
      meter('f1', 'one'),
      node('two', 'root', 'area'),
      meter('f2', 'two'),
    ]);
    expect([saved.status, saved.body.message]).toEqual([200, undefined]);
    const two = await cost('two');
    const site = await cost();
    expect(two.totals.total).not.toBeNull();
    expect(site.totals.total).not.toBeNull();

    await db.query(`UPDATE device SET enabled = false WHERE id = 'main'`);
    (app.get(StatsService) as unknown as { kept?: unknown }).kept = undefined;
    // the area without any Total keeps its sum and its cost
    expect((await cost('two')).totals).toEqual(two.totals);
    expect((await cost('one')).totals.total).toBeNull();
    const after = await cost();
    expect(after.totals.total).toBeNull();
    expect(after.warnings).toContain(noMoneyNote('one', null, 'Asia/Karachi'));
    const energy = (await call('GET', `/energy/nodes?siteId=s1&${q}&grain=hour`)).body;
    const total = (id: string) =>
      energy.nodes.find((n: { nodeId: string }) => n.nodeId === id).total as number;
    // the screens keep the sums: area one from its feeder
    expect(total('root')).toBeCloseTo(total('one') + total('two'), 6);
    expect(energy.warnings).toContain(fromFeedersNote('one'));
  });

  /** Two areas, each with an incomer and a feeder. */
  const twoAreas = async () => {
    await setUp('beside', STATES[0]!);
    const saved = await putTree([
      node('root', null, 'site'),
      node('one', 'root', 'area'),
      meter('main', 'one', true),
      meter('f1', 'one'),
      node('two', 'root', 'area'),
      meter('newm', 'two', true),
      meter('f2', 'two'),
    ]);
    expect([saved.status, saved.body.message]).toEqual([200, undefined]);
  };
  const retire = async (id: string, at: string) => {
    await db.query(`UPDATE device SET enabled = false WHERE id = $1`, [id]);
    await db.query(`INSERT INTO app.device_retirement (device_id, retired_at) VALUES ($1, $2)`, [
      id,
      at,
    ]);
    (app.get(StatsService) as unknown as { kept?: unknown }).kept = undefined;
    app.get(ScopeResolver).invalidate();
  };
  const reportParams = (over: Record<string, unknown> = {}) =>
    ({
      siteId: 's1',
      sources: [],
      period: 'custom',
      from: t('00:00'),
      to: t('04:00'),
      rollup: 'hour',
      includeQuality: true,
      options: {},
      ...over,
    }) as unknown as ReportParams;
  const build =
    (template: typeof co2Template) =>
    (over: Record<string, unknown> = {}) =>
      template.build(app.get(ReportPortsService), reportParams(over), new AbortController().signal);
  const kpi = (
    model: { kpis: { label: string; value: string; note?: string | null }[] },
    label: string,
  ) => model.kpis.find((k) => k.label === label)!;
  const incomerNotes = (notes: string[]) =>
    notes.filter((n) => /incomer|retired on/.test(n) && !isNoMoneyNote(n));

  it('over the date inside an hour: cost and maximum demand stop at the minute, and say so', async () => {
    // two incomers: main (with f1) and f2; main is retired at 01:31
    await setUp('beside', STATES[0]!);
    const saved = await putTree([
      node('root', null, 'site'),
      node('one', 'root', 'area'),
      meter('main', 'one', true),
      meter('f1', 'one'),
      node('two', 'root', 'area'),
      meter('f2', 'two', true),
    ]);
    expect([saved.status, saved.body.message]).toEqual([200, undefined]);
    await retire('main', t('01:31'));
    // a peak of the meter still in service, after the date but in the same hour
    const spike = `FROM tag t WHERE t.device_id = 'f2' AND t.key = 'p_dmd_present'
                    AND s.tag_id = t.id AND s.bucket = '${t('01:45')}'`;
    await db.query(`UPDATE sample_1m s SET avg = 500, min = 500, max = 500 ${spike}`);
    await db.query(`CALL refresh_continuous_aggregate('sample_1h', NULL, NULL)`);
    try {
      // main 00:00 to 01:31 at 120 kW, f2 the same 91 minutes at 36 kW
      const kwh = (91 * (120 + 36)) / 60;
      const long = `from=2026-11-05T00:00:00.000Z&to=${t('04:00')}`;
      for (const grain of ['day', 'month', 'total']) {
        const c = (await call('GET', `/cost?${long}&grain=${grain}`)).body;
        expect(c.offpeakKwh + c.peakKwh).toBeCloseTo(kwh, 3);
        expect(c.mdiPeakKw).toBeCloseTo(120 + 36, 3);
        expect(c.incomplete).toBe(true);
        expect(c.warnings).toContain(noMoneyNote('one', Date.parse(t('01:31')), 'Asia/Karachi'));
      }
      const demand = demandMdiTemplate();
      for (const rollup of ['month', 'day']) {
        const m = await build(demand)({ from: '2026-11-05T00:00:00.000Z', rollup });
        expect(kpi(m, 'Peak demand').value).toBe('156.0');
      }
      const days = await build(demand)({
        from: '2026-11-05T00:00:00.000Z',
        to: '2026-11-13T00:00:00.000Z',
        rollup: 'day',
      });
      // nothing is read for the days after the date
      expect(days.table.rows.filter((r) => r[1] !== null)).toHaveLength(1);
      expect(days.chart!.categories.length).toBeLessThanOrEqual(6);
      const energy = await build(energyUsageTemplate())({ to: t('04:00') });
      const money = noMoneyNote('one', Date.parse(t('01:31')), 'Asia/Karachi');
      expect(kpi(energy, 'Energy cost').value).not.toBe('—');
      expect(kpi(energy, 'Energy cost').note).toContain('partial');
      expect(energy.notes.filter((n) => n === money)).toHaveLength(1);
    } finally {
      await db.query(`UPDATE sample_1m s SET avg = 36, min = 36, max = 36 ${spike}`);
      await db.query(`CALL refresh_continuous_aggregate('sample_1h', NULL, NULL)`);
    }
  });

  it('two incomers lost: the first one counts, and both areas are named', async () => {
    await twoAreas();
    await retire('newm', t('01:00'));
    await retire('main', t('01:30'));
    const c = (await call('GET', `/cost?from=${t('00:00')}&to=${t('04:00')}`)).body;
    // only main's hour before 01:00 is priced
    expect(c.offpeakKwh + c.peakKwh).toBeCloseTo(120, 3);
    const notes = [
      noMoneyNote('two', Date.parse(t('01:00')), 'Asia/Karachi'),
      noMoneyNote('one', Date.parse(t('01:30')), 'Asia/Karachi'),
    ];
    expect(c.warnings.filter((w: string) => /so no cost/.test(w))).toEqual(notes);
    const mdi = await build(demandMdiTemplate())();
    expect(mdi.notes.filter((n) => /so no maximum/.test(n))).toEqual([
      noMoneyNote('two', Date.parse(t('01:00')), 'Asia/Karachi', 'maximum demand'),
      noMoneyNote('one', Date.parse(t('01:30')), 'Asia/Karachi', 'maximum demand'),
    ]);
  });

  it('reports name only the areas behind their figures, once, and the cost tile says why it is a dash', async () => {
    await twoAreas();
    await db.query(`UPDATE device SET enabled = false WHERE id = 'main'`);
    (app.get(StatsService) as unknown as { kept?: unknown }).kept = undefined;
    const two = [{ kind: 'node', id: 'two' }];
    for (const template of [energyUsageTemplate(), co2Template, powerFactorTemplate()]) {
      const whole = await build(template)();
      expect(incomerNotes(whole.notes)).toEqual([fromFeedersNote('one')]);
      const other = await build(template)({ sources: two });
      expect(incomerNotes(other.notes)).toEqual([]);
    }
    const energy = await build(energyUsageTemplate())();
    expect(kpi(energy, 'Energy cost')).toMatchObject({
      value: '—',
      note: noMoneyNote('one', null, 'Asia/Karachi'),
    });
  });

  it('an area Total retired below a live incomer: the site is not "from feeders", the area says it stops', async () => {
    await setUp('beside', STATES[0]!);
    const saved = await putTree([
      node('root', null, 'site'),
      meter('main', 'root', true),
      node('sub', 'root', 'area'),
      meter('f1', 'sub', true),
      meter('f2', 'sub'),
    ]);
    expect([saved.status, saved.body.message]).toEqual([200, undefined]);
    await retire('f1', t('01:00'));
    const stops = 'f1 was retired on 10 Nov 06:00; nothing is counted for it after that.';
    const energy = (
      await call('GET', `/energy/nodes?siteId=s1&from=${t('00:00')}&to=${t('04:00')}&grain=hour`)
    ).body;
    expect(incomerNotes(energy.warnings)).toEqual([stops]);
    for (const template of [energyUsageTemplate(), co2Template]) {
      // the site total is the live incomer: a report on it does not name the area's meter, the energy screen does
      expect(incomerNotes((await build(template)()).notes)).toEqual([]);
      const sub = await build(template)({ sources: [{ kind: 'node', id: 'sub' }] });
      expect(incomerNotes(sub.notes)).toContain(stops);
      // a report on a meter the lost one does not belong to does not name it
      const other = await build(template)({ sources: [{ kind: 'node', id: 'f2' }] });
      expect(incomerNotes(other.notes)).not.toContain(stops);
      // after the date: the area is from feeders, the site is still its own incomer
      const later = { from: t('02:00') };
      expect(incomerNotes((await build(template)(later)).notes)).toEqual([]);
      const subLater = await build(template)({ ...later, sources: [{ kind: 'node', id: 'sub' }] });
      expect(incomerNotes(subLater.notes)).toEqual([fromFeedersNote('sub')]);
    }
  });

  /** kWh and peak of the cost, and the site's metered total, for a window of the swap day. */
  const money = async (from: string, to: string) => {
    const q = `from=${t(from)}&to=${t(to)}`;
    const c = (await call('GET', `/cost?${q}`)).body;
    const e = (await call('GET', `/energy/nodes?siteId=s1&${q}&grain=hour`)).body;
    return {
      kwh: c.offpeakKwh === null ? null : c.offpeakKwh + c.peakKwh,
      mdi: c.mdiPeakKw,
      site: e.nodes.find((n: { nodeId: string }) => n.nodeId === 'root').total,
      warnings: c.warnings as string[],
    };
  };

  it('link saved but the old Total left in the tree: the successor beside it is the incomer, not missing', async () => {
    await setUp('beside', {
      key: 'stale tree',
      incomers: [
        ['main', true],
        ['newm', false],
      ],
      oldOut: 'dated',
      link: true,
      running: 'newm',
    });
    // 120 kW all along, one place: 240 kWh in two hours, never the feeders added to it
    for (const [from, to, kwh] of [
      ['00:00', '02:00', 240],
      ['00:00', '04:00', 480],
      ['02:00', '04:00', 240],
    ] as const) {
      const got = await money(from, to);
      expect([from, to, got]).toEqual([from, to, { kwh, mdi: 120, site: kwh, warnings: [] }]);
    }

    // the demand screen, the balance and the reports read the successor as the incomer too
    const q = `from=${t('00:00')}&to=${t('04:00')}`;
    const d = (await call('GET', `/demand?${q}&series=true`)).body;
    const kw = (hhmm: string) =>
      d.series.find((p: { start: string }) => p.start === t(hhmm))?.kw ?? null;
    expect([kw('01:00'), kw('03:00'), d.warnings]).toEqual([120, 120, []]);
    const b = (await call('GET', `/nodes/root/energy-balance?siteId=s1&${q}&grain=hour`)).body;
    expect([b.incomer?.nodeId, b.summary.incomerKwh, b.warnings]).toEqual(['newm', 480, []]);
    const energy = await build(energyUsageTemplate())({ to: t('04:00') });
    expect(energy.table.totalRow?.[1]).toBe(480);
    expect(incomerNotes(energy.notes)).toEqual([]);
    const mdi = await build(demandMdiTemplate())();
    expect(kpi(mdi, 'Peak demand').value).toBe('120.0');
    expect(incomerNotes(mdi.notes)).toEqual([]);
  });

  it('one area with a replaced meter and another that lost its incomer: both rules hold together', async () => {
    await setUp('beside', STATES[1]!);
    await db.query(`UPDATE device SET enabled = true`);
    const saved = await putTree([
      node('root', null, 'site'),
      node('one', 'root', 'area'),
      meter('newm', 'one', true),
      node('two', 'root', 'area'),
      meter('f1', 'two', true),
      meter('f2', 'two'),
    ]);
    expect([saved.status, saved.body.message]).toEqual([200, undefined]);
    await db.query(`UPDATE device SET enabled = false WHERE id IN ('main', 'f1')`);
    await db.query(
      `INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('main', $1), ('f1', $2)`,
      [SWAP, t('03:00')],
    );
    await db.query(
      `INSERT INTO app.meter_replacement (id, site_id, node_id, old_device_id, new_device_id, old_end_at, new_start_at)
       VALUES (gen_random_uuid(), 's1', 'newm', 'main', 'newm', $1, $1)`,
      [SWAP],
    );
    (app.get(StatsService) as unknown as { kept?: unknown }).kept = undefined;

    // to 03:00, when area two lost its incomer: old 240 + new 120 at area one, f1 180 at area two
    const got = await money('00:00', '04:00');
    expect([got.kwh, got.site]).toEqual([540, 660]);
    expect(got.warnings.filter(isNoMoneyNote)).toEqual([
      noMoneyNote('two', Date.parse(t('03:00')), 'Asia/Karachi'),
    ]);
    expect(got.warnings.filter((w) => w.startsWith('The total is partial'))).toEqual([]);
  });

  // docs/office-pre-setup-design.md: the meter ID stays when a meter is replaced. Last: it adds readings.
  it('same ID kept (the written practice): nothing is added twice', async () => {
    await db.query(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT $1::timestamptz + i * INTERVAL '1 minute', t.id, i * 2000, 0
         FROM generate_series(1, 120) i, tag t WHERE t.device_id = 'main' AND t.is_counter`,
      [SWAP],
    );
    await db.query(
      `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
       SELECT $1::timestamptz + i * INTERVAL '1 minute', t.id, 120, 120, 120, 1, 1, 0
         FROM generate_series(0, 119) i, tag t WHERE t.device_id = 'main' AND t.key = 'p_dmd_present'`,
      [SWAP],
    );
    await db.query(
      `SELECT ems_compute_energy('2026-11-09T00:00:00Z'::timestamptz, '2026-11-12T00:00:00Z'::timestamptz)`,
    );
    for (const cagg of ['energy_1h', 'energy_1d', 'sample_1h'])
      await db.query(`CALL refresh_continuous_aggregate('${cagg}', NULL, NULL)`);
    check('same ID', lines(await figures('beside', STATES[0]!)));
  });
});
