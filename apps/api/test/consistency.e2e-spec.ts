import { createHash, randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  CSRF_HEADER,
  CSRF_VALUE,
  EMPTY_TARIFF,
  SESSION_COOKIE,
  layoutHierarchy,
  type HierarchyNodeInput,
} from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import {
  HierarchyRepository,
  SessionRepository,
  UserRepository,
} from '../src/app-db/app.repositories';
import { ScopeResolver } from '../src/alarms/scope-resolver';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';
import { setRates } from './tariff-save';

/**
 * X3.2a: API half of the consistency suite (checks 1, 3, 4, 5, 7, 8, 9 and 10 of the plan; the web half is
 * `apps/web/e2e/consistency.spec.ts`). The same quantity read through different endpoints must give the same number.
 *
 * Meter-selection rules under test (owner, binding): an empty selection is the site total; an ancestor and its
 * descendant are never summed; retired meters are never counted in a sum (a sole retired selection shows its own, 2026-12-08); a duplicate live Total counts once (#175). Nothing
 * below depends on what a load is called: the tree is plain ids, and every expected number is `rate x minutes`.
 *
 * Seeded tree (rate = Wh per minute of the e_act_del counter; every counter is linear, one reading per minute):
 *   plant (site)
 *     utility (supply)
 *       tx-1 (transformer)  inc-1 (Total, 100)   area-a (area): a-tot (Total, 60), a1 (30), a2 (20)
 *       tx-2 (transformer)  inc-2 (Total, 80)    area-b (area): b1 (25), b-old (RETIRED, 15)
 * The site has no Total of its own: it is measured by the sum of the two transformer incomers (180). Added later, by
 * writing the repository directly because PUT /hierarchy rejects it (multiple_totals): a second live Total under
 * area-a (a-tot2, 500) and under tx-2 (inc-2b, 700). Their rates are large so a double count is unmistakable.
 *
 * Windows (PKT, end exclusive; every figure below states which one it uses):
 *   A   Mon 09 Nov 2026 00:00 .. Fri 13 Nov 00:00 (4 days = 5760 min, the whole seeded range)
 *   B   Tue 10 Nov .. Thu 12 Nov (2 days)
 *   D1  Tue 10 Nov .. Wed 11 Nov (1 day; the cost window, demand samples exist for it)
 *   NOV and YEAR for the grain check.
 */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const CSRF = { [CSRF_HEADER]: CSRF_VALUE };

const A = { from: '2026-11-09T00:00:00+05:00', to: '2026-11-13T00:00:00+05:00', minutes: 5760 };
const B = { from: '2026-11-10T00:00:00+05:00', to: '2026-11-12T00:00:00+05:00', minutes: 2880 };
const D1 = { from: '2026-11-10T00:00:00+05:00', to: '2026-11-11T00:00:00+05:00', minutes: 1440 };
const NOV = { from: '2026-11-01T00:00:00+05:00', to: '2026-12-01T00:00:00+05:00', minutes: 5760 };
const YEAR = { from: '2026-01-01T00:00:00+05:00', to: '2027-01-01T00:00:00+05:00', minutes: 5760 };
type Win = { from: string; to: string };
const DAYS_OF_A: Win[] = [9, 10, 11, 12].map((d) => ({
  from: `2026-11-${String(d).padStart(2, '0')}T00:00:00+05:00`,
  to: `2026-11-${String(d + 1).padStart(2, '0')}T00:00:00+05:00`,
}));

/** Wh per minute of each seeded counter. */
const RATE = {
  inc1: 100,
  inc2: 80,
  atot: 60,
  a1: 30,
  a2: 20,
  b1: 25,
  old: 15,
  btot: 40,
  atot2: 500,
  inc2b: 700,
} as const;
/** kWh of a linear counter over a number of whole minutes. */
const kwh = (rate: number, minutes: number) => (rate * minutes) / 1000;

const TARIFF = {
  schemaVersion: 1,
  currency: 'PKR',
  peakWindows: [{ startHour: 18, endHour: 22 }],
  peakRatePerKwh: 41,
  offPeakRatePerKwh: 32,
  mdiRatePerKw: 1250,
  fixedChargePerMonth: 150000,
};

const node = (
  id: string,
  parentId: string | null,
  kind: string,
  extra: Record<string, unknown> = {},
) => ({ id, parentId, kind, name: `Name ${id}`, ...extra });

const TREE = [
  node('plant', null, 'site'),
  node('utility', 'plant', 'supply'),
  node('tx-1', 'utility', 'transformer'),
  node('inc-1', 'tx-1', 'meter', { deviceId: 'd-inc1', isTotal: true }),
  node('area-a', 'tx-1', 'area'),
  node('a-tot', 'area-a', 'meter', { deviceId: 'd-atot', isTotal: true }),
  node('a1', 'area-a', 'meter', { deviceId: 'd-a1' }),
  node('a2', 'area-a', 'meter', { deviceId: 'd-a2' }),
  node('tx-2', 'utility', 'transformer'),
  node('inc-2', 'tx-2', 'meter', { deviceId: 'd-inc2', isTotal: true }),
  node('area-b', 'tx-2', 'area'),
  node('b1', 'area-b', 'meter', { deviceId: 'd-b1' }),
  node('b-old', 'area-b', 'meter', { deviceId: 'd-old' }), // d-old is disabled: retired, never counted
  node('b-tot', 'area-b', 'meter', { deviceId: 'd-btot', isTotal: true }), // a RETIRED Total: area-b falls back to b1
];

interface NodeRow {
  nodeId: string;
  basis: string;
  total: number | null;
  childrenTotal: number | null;
  unmeteredTotal: number | null;
}
interface DeviceRow {
  deviceId: string;
  total: number | null;
  series: { energyKwh?: number }[];
}
interface Cost {
  configured: boolean;
  offpeakKwh: number | null;
  peakKwh: number | null;
  mdiPeakKw: number | null;
  totals: Record<'offpeak' | 'peak' | 'mdi' | 'fixed' | 'total', number | null>;
  warnings: string[];
}

describe('consistency e2e (API half of X3.2)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let token = '';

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
           ('d-inc1', 's1', 'Incomer 1', 'generic', 70, 'tcp1', true),
           ('d-inc2', 's1', 'Incomer 2', 'generic', 71, 'tcp1', true),
           ('d-atot', 's1', 'Area A total', 'generic', 72, 'tcp1', true),
           ('d-a1', 's1', 'Meter a1', 'generic', 73, 'tcp1', true),
           ('d-a2', 's1', 'Meter a2', 'generic', 74, 'tcp1', true),
           ('d-b1', 's1', 'Meter b1', 'generic', 75, 'tcp1', true),
           ('d-old', 's1', 'Retired meter', 'generic', 76, 'tcp1', false),
           ('d-atot2', 's1', 'Duplicate total A', 'generic', 77, 'tcp1', true),
           ('d-inc2b', 's1', 'Duplicate incomer 2', 'generic', 78, 'tcp1', true),
           ('d-btot', 's1', 'Retired Total of area B', 'generic', 79, 'tcp1', false)`,
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter)
         SELECT d, 'e_act_del', 'Wh', true
           FROM unnest(ARRAY['d-inc1','d-inc2','d-atot','d-a1','d-a2','d-b1','d-old','d-atot2','d-inc2b','d-btot']) AS d`,
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES
           ('d-inc1', 'p_dmd_present', 'kW', false), ('d-inc2', 'p_dmd_present', 'kW', false)`,
      );
      // One reading per minute from Mon 09 Nov 2026 00:00 PKT (= 2026-11-08T19:00Z) to Fri 13 Nov 00:00 PKT.
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT TIMESTAMPTZ '2026-11-08T19:00:00Z' + i * INTERVAL '1 minute', t.id, 1000000 + r.rate * i, 0
           FROM generate_series(0, ${A.minutes}) AS i
           CROSS JOIN (VALUES
             ('d-inc1', ${RATE.inc1}), ('d-inc2', ${RATE.inc2}), ('d-atot', ${RATE.atot}),
             ('d-a1', ${RATE.a1}), ('d-a2', ${RATE.a2}), ('d-b1', ${RATE.b1}), ('d-old', ${RATE.old}),
             ('d-atot2', ${RATE.atot2}), ('d-inc2b', ${RATE.inc2b}), ('d-btot', ${RATE.btot})) AS r(dev, rate)
           JOIN tag t ON t.device_id = r.dev AND t.key = 'e_act_del'`,
      );
      // Demand for D1 only: a 500 kW peak on incomer 1 and a 300 kW peak on incomer 2 (base 120 kW).
      await c.query(
        `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
         SELECT TIMESTAMPTZ '2026-11-09T19:00:00Z' + i * INTERVAL '1 minute', t.id,
                100, 100, CASE WHEN i = 1100 THEN r.peak ELSE 120 END, 6, 6, 0
           FROM generate_series(0, 1439) AS i
           CROSS JOIN (VALUES ('d-inc1', 500), ('d-inc2', 300)) AS r(dev, peak)
           JOIN tag t ON t.device_id = r.dev AND t.key = 'p_dmd_present'`,
      );
      await c.query(
        `SELECT ems_compute_energy('2026-11-08T00:00:00Z'::timestamptz, '2026-11-15T00:00:00Z'::timestamptz)`,
      );
      for (const cagg of ['energy_1h', 'energy_1d']) {
        await c.query(
          `CALL refresh_continuous_aggregate('${cagg}', '2026-10-01T00:00:00Z'::timestamptz, '2026-12-15T00:00:00Z'::timestamptz)`,
        );
      }
    } finally {
      await c.end();
    }
    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      liveUrl: undefined,
      weatherEnabled: false,
    });
    const users = app.get(UserRepository);
    const sessions = app.get(SessionRepository);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const u = await users.create({
      username: 'u-admin',
      displayName: 'admin',
      role: 'admin',
      passwordHash: '!',
    });
    token = randomBytes(32).toString('base64url');
    await sessions.create({
      tokenHash: hashToken(token),
      userId: u.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      ip: null,
      userAgent: null,
    });
    const put = await call('PUT', '/hierarchy', { siteId: 's1', nodes: TREE }, { 'if-match': '0' });
    expect(put.status).toBe(200);
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  const call = async (
    method: 'GET' | 'PUT' | 'POST',
    url: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): Promise<{ status: number; body: any }> => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...CSRF,
        ...extraHeaders,
        cookie: `${SESSION_COOKIE}=${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  };

  const range = (w: Win, grain: string, extra = '') =>
    `from=${encodeURIComponent(w.from)}&to=${encodeURIComponent(w.to)}&grain=${grain}&tagKey=e_act_del${extra}`;
  const energy = async (w: Win, grain = 'day', extra = '') => {
    const r = await call('GET', `/energy/nodes?${range(w, grain, extra)}`);
    expect(r.status).toBe(200);
    return r.body as { nodes: NodeRow[]; devices: DeviceRow[]; unassigned: string[] };
  };
  const nodeOf = (e: { nodes: NodeRow[] }, id: string) => e.nodes.find((n) => n.nodeId === id)!;
  const deviceOf = (e: { devices: DeviceRow[] }, id: string) =>
    e.devices.find((d) => d.deviceId === id)!;
  const balance = async (nodeId: string, w: Win, grain = 'day') => {
    const r = await call('GET', `/nodes/${nodeId}/energy-balance?${range(w, grain)}`);
    expect(r.status).toBe(200);
    return r.body;
  };
  const cost = async (w: Win, nodeIds?: string) => {
    const r = await call(
      'GET',
      `/cost?from=${encodeURIComponent(w.from)}&to=${encodeURIComponent(w.to)}&grain=total${
        nodeIds === undefined ? '' : `&nodeIds=${nodeIds}`
      }`,
    );
    expect(r.status).toBe(200);
    return r.body as Cost;
  };
  const costKwh = (c: Cost) => (c.peakKwh ?? 0) + (c.offpeakKwh ?? 0);
  const close = (actual: number | null, expected: number, digits = 2) => {
    expect(actual).not.toBeNull();
    expect(actual as number).toBeCloseTo(expected, digits);
  };

  // ---------------------------------------------------------------------------------------------- the seeded tree

  it('the tree is stored; the disabled meter is listed as retired and nothing else is', async () => {
    const h = await call('GET', '/hierarchy?siteId=s1');
    expect(h.status).toBe(200);
    expect(h.body.nodes).toHaveLength(TREE.length);
    expect(h.body.retired.map((r: { id: string }) => r.id)).toContain('d-old');
    expect(h.body.retired.map((r: { id: string }) => r.id)).not.toContain('d-a1');
  });

  it('B5.4e: the Energy Usage preview total equals GET /energy/nodes for the same parameters', async () => {
    const nodes = await energy(B);
    const preview = await call('POST', '/reports/preview', {
      template: 'energy_usage',
      sources: [],
      period: 'custom',
      from: B.from,
      to: B.to,
      rollup: 'day',
    });
    expect(preview.status).toBe(200);
    const total = preview.body.table.totalRow?.[1] as number;
    // the report rounds kWh to whole units, as the web document does
    close(total, nodeOf(nodes, 'plant').total!, 0);
    close(total, kwh(RATE.inc1 + RATE.inc2, B.minutes), 0);
    // a node selection reads the same number as that node of /energy/nodes
    const area = await call('POST', '/reports/preview', {
      template: 'energy_usage',
      sources: [{ kind: 'node', id: 'area-a' }],
      period: 'custom',
      from: B.from,
      to: B.to,
      rollup: 'day',
    });
    expect(area.status).toBe(200);
    close(area.body.table.totalRow?.[1] as number, nodeOf(nodes, 'area-a').total!, 0);
  });

  it('9. before any tariff is stored the cost is configured false with no amounts', async () => {
    expect((await call('GET', '/cost/tariff')).body.peakRatePerKwh).toBeNull();
    const off = await cost(D1);
    expect(off.configured).toBe(false);
    expect(off.totals).toEqual({ offpeak: null, peak: null, mdi: null, fixed: null, total: null });
  });

  // ------------------------------------------------------------------------------------ 1. one window, four readers

  it('1. window A: /energy/nodes, the sum of its days, the incomers and the balance agree', async () => {
    const week = await energy(A);
    const site = nodeOf(week, 'plant');
    expect(site.basis).toBe('total_meter');
    close(site.total, kwh(RATE.inc1 + RATE.inc2, A.minutes)); // two incomers, no Total of its own: they add up

    // the same window read as four one-day windows
    let days = 0;
    for (const d of DAYS_OF_A) days += nodeOf(await energy(d), 'plant').total!;
    close(days, site.total!);

    // the same figure read per device
    close(deviceOf(week, 'd-inc1').total! + deviceOf(week, 'd-inc2').total!, site.total!);

    // the balance of the site: its incomer is the site total, the residual is the unmetered part
    const bal = await balance('plant', A);
    close(bal.summary.incomerKwh, site.total!);
    close(bal.summary.childrenKwh, site.childrenTotal!);
    close(bal.summary.residualKwh, site.unmeteredTotal!);

    // and for a sub-window, B, the same relations hold on the same numbers
    const w2 = nodeOf(await energy(B), 'plant');
    close(w2.total, kwh(RATE.inc1 + RATE.inc2, B.minutes));
  });

  // -------------------------------------------------------------------------------------- 3. balance and the residual

  it('3. balance: children plus residual equal the incomer in every bucket and in the summary', async () => {
    const bal = await balance('plant', A);
    expect(bal.incomer.deviceIds.sort()).toEqual(['d-inc1', 'd-inc2']);
    expect(bal.children.map((c: { nodeId: string }) => c.nodeId)).toEqual(['area-a', 'area-b']);
    expect(bal.series).toHaveLength(4);
    for (const b of bal.series) {
      close(b.incomerKwh, kwh(RATE.inc1 + RATE.inc2, 1440));
      close(b.childrenKwh + b.residualKwh, b.incomerKwh);
      close(
        b.byChild.reduce((a: number, x: number | null) => a + (x ?? 0), 0),
        b.childrenKwh,
      );
    }
    close(bal.summary.childrenKwh + bal.summary.residualKwh, bal.summary.incomerKwh);
    close(bal.summary.childrenKwh, kwh(RATE.atot + RATE.b1, A.minutes));
    // a node with its own Total: that meter is the incomer, its meters are the children
    const a = await balance('area-a', A);
    expect(a.incomer.deviceIds).toEqual(['d-atot']);
    expect(a.children.map((c: { nodeId: string }) => c.nodeId)).toEqual(['a1', 'a2']);
    close(a.summary.incomerKwh, kwh(RATE.atot, A.minutes));
    close(a.summary.residualKwh, kwh(RATE.atot - RATE.a1 - RATE.a2, A.minutes));
  });

  // ------------------------------------------------------------------------------------------ 4. ranking = children

  it('4. window A: the ranking (children) sums to the children total of every node, and to the balance', async () => {
    const e = await energy(A);
    const site = nodeOf(e, 'plant');
    const areaA = nodeOf(e, 'area-a');
    const areaB = nodeOf(e, 'area-b');
    close(areaA.total, kwh(RATE.atot, A.minutes));
    close(areaB.total, kwh(RATE.b1, A.minutes));
    close(site.childrenTotal, areaA.total! + areaB.total!);
    close(site.unmeteredTotal, site.total! - site.childrenTotal!);
    // area-a: its own Total against its meters
    close(areaA.childrenTotal, kwh(RATE.a1 + RATE.a2, A.minutes));
    close(areaA.unmeteredTotal, kwh(RATE.atot - RATE.a1 - RATE.a2, A.minutes));
    // the rows the ranking is made of, one per device, add up to the same children total
    close(deviceOf(e, 'd-a1').total! + deviceOf(e, 'd-a2').total!, areaA.childrenTotal!);
    // supply and transformer nodes are looked through: they measure nothing of their own
    for (const id of ['utility', 'tx-1', 'tx-2']) expect(nodeOf(e, id).total).toBeNull();
    // the balance reports the same children
    const bal = await balance('plant', A);
    close(bal.summary.childrenKwh, site.childrenTotal!);
  });

  describe('with the tariff stored', () => {
    beforeAll(async () => {
      await setRates(call, TARIFF);
    });

    // ---------------------------------------------------------------------------------------------- 5. retired meters

    it('5. a retired meter is in no total: energy nodes, balance, cost and the scope resolver', async () => {
      const e = await energy(A);
      // area-b is b1 only; the retired meter (15 Wh/min) adds nothing to any parent
      close(nodeOf(e, 'area-b').total, kwh(RATE.b1, A.minutes));
      close(nodeOf(e, 'plant').childrenTotal, kwh(RATE.atot + RATE.b1, A.minutes));
      // balance of area-b (no Total, so no residual): the retired meter is not a child
      const bal = await balance('area-b', A);
      expect(bal.children.map((c: { nodeId: string }) => c.nodeId)).toEqual(['b1']);
      const kids = bal.series.reduce(
        (a: number, b: { childrenKwh: number | null }) => a + (b.childrenKwh ?? 0),
        0,
      );
      close(kids, kwh(RATE.b1, A.minutes));
      // cost: area-b has lost its incomer (retired Total, b1 running), so a dash (owner decision 2026-12-26)
      const areaB = await cost(D1, 'area-b');
      expect(areaB.totals.total).toBeNull();
      expect(areaB.warnings.join(' ')).toMatch(/incomer missing/);
      // a retired meter chosen alone shows its own cost (2026-12-08), with a warning; no sum ever counts it
      const old = await cost(D1, 'b-old');
      close(costKwh(old), kwh(RATE.old, D1.minutes));
      expect(old.warnings.join(' ')).toMatch(/meter d-old is retired; showing its own cost/);
      expect(old.warnings.join(' ')).not.toMatch(/no active meter/);
      const both = await cost(D1, 'b-old,b1');
      close(costKwh(both), kwh(RATE.b1, D1.minutes));
      // C4: left out of the sum, and the response says so
      expect(both.warnings.join(' ')).toMatch(/meter d-old is retired and was not counted/);
      // the alarm scope resolver
      const resolver = app.get(ScopeResolver, { strict: false });
      const dir = await resolver.directory('s1');
      expect(resolver.nodeDevices(dir, 'area-b', true)).toEqual(['d-b1']);
      expect(resolver.nodeDevices(dir, 'plant', true)).not.toContain('d-old');
      // b1 is never read as the incomer of area-b by a demand alarm (owner answers 20, 133)
      expect(resolver.coveringTotals(dir, 'area-b')).toEqual([]);
    });

    it('5. a retired Total: the screens fall back to its meters; cost and demand are not given', async () => {
      const e = await energy(A);
      const areaB = nodeOf(e, 'area-b');
      expect(areaB.basis).toBe('children_sum'); // not total_meter: the retired Total (40 Wh/min) is not the node
      close(areaB.total, kwh(RATE.b1, A.minutes));
      const bal = await balance('area-b', A);
      expect(bal.incomer).toBeNull();
      expect(bal.children.map((c: { nodeId: string }) => c.nodeId)).toEqual(['b1']);
      const c = await cost(D1, 'area-b');
      expect(c.totals.total).toBeNull();
      expect(c.warnings.join(' ')).toMatch(
        /incomer missing, so no cost or maximum demand is given/,
      );
      const resolver = app.get(ScopeResolver, { strict: false });
      expect(resolver.coveringTotals(await resolver.directory('s1'), 'area-b')).toEqual([]);
    });

    // ----------------------------------------------------------------------------------- 6. empty selection = site total

    it('6. cost: an empty selection is the site total (the incomers), not the sum of every meter', async () => {
      const empty = await cost(D1);
      const site = await cost(D1, 'plant');
      expect(costKwh(empty)).toBeCloseTo(costKwh(site), 6);
      expect(empty.totals.total).toBe(site.totals.total);
      const e = await energy(D1);
      close(costKwh(empty), nodeOf(e, 'plant').total!); // the same kWh as /energy/nodes for the same day
      close(costKwh(empty), kwh(RATE.inc1 + RATE.inc2, D1.minutes));
      // not every live meter added up
      const everyMeter = e.devices
        .filter(
          (d) => d.deviceId !== 'd-old' && d.deviceId !== 'd-atot2' && d.deviceId !== 'd-inc2b',
        )
        .reduce((a, d) => a + (d.total ?? 0), 0);
      expect(everyMeter).toBeGreaterThan(costKwh(empty) + 1);
    });

    // ------------------------------------------------------------------------------------------ 7. no double counting

    it('7. an ancestor wins over its descendants; unrelated groups add', async () => {
      const area = await cost(D1, 'area-a');
      close(costKwh(area), kwh(RATE.atot, D1.minutes)); // the Total meter, not Total + a1 + a2
      // a meter under a selected area is not added again
      const both = await cost(D1, 'area-a,a1');
      expect(costKwh(both)).toBeCloseTo(costKwh(area), 6);
      expect(both.totals.total).toBe(area.totals.total);
      expect(both.warnings.join(' ')).toMatch(/not added again/);
      // site plus a node below it is the site
      const site = await cost(D1, 'plant');
      const withKid = await cost(D1, 'plant,tx-1,area-b');
      expect(costKwh(withKid)).toBeCloseTo(costKwh(site), 6);
      expect(withKid.totals.total).toBe(site.totals.total);
      // two unrelated picks add: a-tot (60) + b1 (25)
      const two = await cost(D1, 'area-a,b1');
      close(costKwh(two), kwh(RATE.atot + RATE.b1, D1.minutes));
      close(costKwh(two), costKwh(area) + costKwh(await cost(D1, 'b1')));
      // area-b has lost its incomer, so a sum that takes it in is a dash, not a part of the answer
      expect((await cost(D1, 'area-a,area-b')).totals.total).toBeNull();
      // the same rule on the energy plan: the site never includes its areas on top of its incomers
      const e = await energy(D1);
      close(nodeOf(e, 'plant').total, kwh(RATE.inc1 + RATE.inc2, D1.minutes));
    });

    it('7b. a live Total picked with a node it measures is the Total alone (X3.Q)', async () => {
      // a-tot is the Total of area-a: picking it with one of the area's meters must not add them
      const tot = await cost(D1, 'a-tot');
      const both = await cost(D1, 'a-tot,a1');
      expect(costKwh(both)).toBeCloseTo(costKwh(tot), 6);
      expect(both.totals.total).toBe(tot.totals.total);
      expect(both.warnings.join(' ')).toMatch(/not added again/);
      const flipped = await cost(D1, 'a1,a2,a-tot');
      expect(flipped.totals.total).toBe(tot.totals.total);
    });

    // ------------------------------------------------------------------------------------------------- 8. grain totals

    it('8. hour, day and month grains give one total for the same range', async () => {
      for (const [, win, grains] of [
        ['window A', A, ['hour', 'day', 'month']],
        ['month Nov', NOV, ['hour', 'day', 'month']],
        ['year 2026', YEAR, ['day', 'month']], // hour grain is limited to 62 days
      ] as const) {
        const siteTotals: number[] = [];
        const incomerTotals: number[] = [];
        const balanceTotals: number[] = [];
        for (const grain of grains) {
          const e = await energy(win, grain);
          siteTotals.push(nodeOf(e, 'plant').total!);
          const inc = deviceOf(e, 'd-inc1');
          incomerTotals.push(inc.total!);
          // the buckets add up to the stated total
          const buckets = inc.series.reduce((a, s) => a + (s.energyKwh ?? 0), 0);
          expect(buckets).toBeCloseTo(inc.total!, 2);
          const bal = await balance('plant', win, grain);
          balanceTotals.push(bal.summary.incomerKwh);
        }
        // the data lies inside every one of these windows, so all of them hold the same energy
        for (const t of siteTotals) {
          expect(t).toBeCloseTo(kwh(RATE.inc1 + RATE.inc2, A.minutes), 2);
        }
        for (const t of incomerTotals) {
          expect(t).toBeCloseTo(kwh(RATE.inc1, A.minutes), 2);
        }
        for (const t of balanceTotals) {
          expect(t).toBeCloseTo(kwh(RATE.inc1 + RATE.inc2, A.minutes), 2);
        }
      }
      // the bucket count is what the grain says
      const hourly = await energy(A, 'hour', '&deviceId=d-inc1');
      expect(hourly.devices[0]!.series).toHaveLength(96);
      expect((await energy(A, 'day', '&deviceId=d-inc1')).devices[0]!.series).toHaveLength(4);
      expect((await energy(NOV, 'month', '&deviceId=d-inc1')).devices[0]!.series).toHaveLength(1);
    });

    // ------------------------------------------------------------------------------------------------------- 9. cost

    it('9. cost is the sum of TOU energy x rate, the MDI charge and the fixed charge; no tariff gives configured false', async () => {
      // Day D1: 100 + 80 Wh/min = 10.8 kWh/h; the peak window is 18:00 to 22:00 (4 h); peaks 500 + 300 kW.
      const r = await cost(D1);
      expect(r.configured).toBe(true);
      close(r.peakKwh, 10.8 * 4, 1);
      close(r.offpeakKwh, 10.8 * 20, 1);
      expect(r.mdiPeakKw).toBe(800); // the sum of the two meter peaks (an upper bound, said in a warning)
      close(r.totals.peak, 10.8 * 4 * TARIFF.peakRatePerKwh, 1);
      close(r.totals.offpeak, 10.8 * 20 * TARIFF.offPeakRatePerKwh, 1);
      close(r.totals.mdi, (800 * TARIFF.mdiRatePerKw) / 30, 1); // one day of a 30 day month
      close(r.totals.fixed, TARIFF.fixedChargePerMonth / 30, 1);
      const parts = r.totals.offpeak! + r.totals.peak! + r.totals.mdi! + r.totals.fixed!;
      expect(r.totals.total).toBeCloseTo(parts, 6);
      // the energy in the cost is the energy of /energy/nodes for the same day
      close(costKwh(r), nodeOf(await energy(D1), 'plant').total!);

      // with no tariff the API says so and gives no amounts (the web page then shows the Preview badge). Rates
      // without energy rates cannot be saved (answer 149), so the stored rows are emptied directly
      const refused = await call('POST', '/cost/tariff/versions/preview', {
        action: 'create',
        effectiveFrom: '2030-01-01',
        tariff: EMPTY_TARIFF,
      });
      expect(refused.status).toBe(400);
      const db = new Client({ connectionString: fixture.dsn });
      await db.connect();
      try {
        await db.query('UPDATE app.tariff_version SET rates = $1::jsonb', [
          JSON.stringify(EMPTY_TARIFF),
        ]);
      } finally {
        await db.end();
      }
      const off = await cost(D1);
      expect(off.configured).toBe(false);
      expect(off.totals).toEqual({
        offpeak: null,
        peak: null,
        mdi: null,
        fixed: null,
        total: null,
      });
      await setRates(call, TARIFF);
    });

    // ---------------------------------------------------------------------------------------- 10. demand rule sources

    it('10. a demand rule on a two-incomer node sums the incomers; a pinned meter uses only that meter (#167)', async () => {
      const resolver = app.get(ScopeResolver, { strict: false });
      const dir = await resolver.directory('s1');
      const sum = { mode: 'sum' } as const;
      // site, supply: both transformer incomers; each transformer: its own incomer
      for (const id of ['plant', 'utility', null]) {
        expect(resolver.demandSources(dir, id, sum)).toEqual({
          ids: ['d-inc1', 'd-inc2'],
          mode: 'sum',
        });
      }
      expect(resolver.demandSources(dir, 'plant', undefined).ids).toEqual(['d-inc1', 'd-inc2']); // sum is the default
      expect(resolver.demandSources(dir, 'tx-1', sum).ids).toEqual(['d-inc1']);
      // an area with its own Total: that meter, never its meters on top
      expect(resolver.demandSources(dir, 'area-a', sum).ids).toEqual(['d-atot']);
      // the incomers the rule sums are exactly the ones whose energy makes up the site total
      const e = await energy(A);
      close(
        resolver
          .demandSources(dir, 'plant', sum)
          .ids.reduce((a, id) => a + (deviceOf(e, id).total ?? 0), 0),
        nodeOf(e, 'plant').total!,
      );

      // pinned: that meter only, whatever else covers the node
      expect(resolver.demandSources(dir, 'plant', { mode: 'meter', deviceId: 'd-inc1' })).toEqual({
        ids: ['d-inc1'],
        mode: 'meter',
      });
      expect(resolver.demandSources(dir, 'plant', { mode: 'meter', deviceId: 'd-a1' })).toEqual({
        ids: ['d-a1'],
        mode: 'meter',
      });
      // a pin that cannot be served says why and never falls back to the sum
      const retired = resolver.demandSources(dir, 'plant', { mode: 'meter', deviceId: 'd-old' });
      expect(retired.ids).toEqual([]);
      expect(retired.unresolved).toMatch(/retired/);
      const outside = resolver.demandSources(dir, 'tx-1', { mode: 'meter', deviceId: 'd-inc2' });
      expect(outside.ids).toEqual([]);
      expect(outside.unresolved).toMatch(/not under the rule node/);
      const ghost = resolver.demandSources(dir, 'plant', { mode: 'meter', deviceId: 'ghost' });
      expect(ghost.ids).toEqual([]);
      expect(ghost.unresolved).toMatch(/does not exist/);
    });

    // --------------------------------------------------------------- #175: a duplicate live Total under one parent

    describe('a duplicate live Total under one parent counts once (#175)', () => {
      let before: {
        site: NodeRow;
        areaA: NodeRow;
        areaB: NodeRow;
        cost: Cost;
        costArea: Cost;
      };

      beforeAll(async () => {
        const e = await energy(A);
        before = {
          site: nodeOf(e, 'plant'),
          areaA: nodeOf(e, 'area-a'),
          areaB: nodeOf(e, 'area-b'),
          cost: await cost(D1),
          costArea: await cost(D1, 'area-a'),
        };
        // PUT /hierarchy rejects two Totals under one parent, so the duplicates are written to the repository directly
        // (the shape an older save or a hand edit can leave behind).
        const h = await call('GET', '/hierarchy?siteId=s1');
        const stored = (h.body.nodes as Record<string, unknown>[]).map((n) => ({ ...n }));
        const inputs = [
          ...stored,
          node('a-tot2', 'area-a', 'meter', { deviceId: 'd-atot2', isTotal: true, sortOrder: 99 }),
          node('inc-2b', 'tx-2', 'meter', { deviceId: 'd-inc2b', isTotal: true, sortOrder: 99 }),
        ] as unknown as HierarchyNodeInput[];
        const laid = layoutHierarchy(inputs);
        const doc = { siteId: 's1', nodes: laid };
        const res = await app
          .get(HierarchyRepository)
          .replace(
            's1',
            h.body.revision as number,
            laid,
            doc,
            createHash('sha256').update(JSON.stringify(doc)).digest('hex'),
            'consistency-spec',
          );
        expect(res.kind).not.toBe('conflict');
        app.get(ScopeResolver, { strict: false }).invalidate();
      });

      it('the duplicates are stored, two live Totals under each of the two parents', async () => {
        const h = await call('GET', '/hierarchy?siteId=s1');
        for (const parent of ['area-a', 'tx-2']) {
          const totals = h.body.nodes.filter(
            (n: { parentId: string | null; isTotal: boolean }) =>
              n.parentId === parent && n.isTotal,
          );
          expect(totals).toHaveLength(2);
        }
      });

      it('7. /energy/nodes: the site, the areas and their children totals are what they were', async () => {
        const e = await energy(A);
        close(nodeOf(e, 'plant').total, before.site.total!);
        close(nodeOf(e, 'plant').childrenTotal, before.site.childrenTotal!);
        close(nodeOf(e, 'area-a').total, before.areaA.total!);
        close(nodeOf(e, 'area-a').childrenTotal, before.areaA.childrenTotal!); // the duplicate is not a child
        close(nodeOf(e, 'area-a').unmeteredTotal, before.areaA.unmeteredTotal!); // so it is never negative
        expect(nodeOf(e, 'area-a').unmeteredTotal!).toBeGreaterThanOrEqual(0);
        close(nodeOf(e, 'area-b').total, before.areaB.total!);
        // the first Total is the node; the duplicate meter is a plain meter row of its own, in no parent
        close(nodeOf(e, 'area-a').total, kwh(RATE.atot, A.minutes));
      });

      it('7. balance: the incomer and the children ignore the duplicates', async () => {
        const site = await balance('plant', A);
        expect(site.incomer.deviceIds.sort()).toEqual(['d-inc1', 'd-inc2']);
        close(site.summary.incomerKwh, before.site.total!);
        close(site.summary.childrenKwh, before.site.childrenTotal!);
        const a = await balance('area-a', A);
        expect(a.incomer.deviceIds).toEqual(['d-atot']);
        expect(a.children.map((c: { nodeId: string }) => c.nodeId)).toEqual(['a1', 'a2']);
        close(a.summary.childrenKwh + a.summary.residualKwh, a.summary.incomerKwh);
      });

      it('7. cost: the site and the area are counted once', async () => {
        const site = await cost(D1);
        expect(costKwh(site)).toBeCloseTo(costKwh(before.cost), 6);
        expect(site.totals.total).toBe(before.cost.totals.total);
        const area = await cost(D1, 'area-a');
        expect(costKwh(area)).toBeCloseTo(costKwh(before.costArea), 6);
        close(costKwh(area), kwh(RATE.atot, D1.minutes));
      });

      it('10. demand: the covering incomers do not include a duplicate', async () => {
        const resolver = app.get(ScopeResolver, { strict: false });
        const dir = await resolver.directory('s1');
        expect(resolver.coveringTotals(dir, 'plant')).toEqual(['d-inc1', 'd-inc2']);
        expect(resolver.coveringTotals(dir, 'area-a')).toEqual(['d-atot']);
        expect(resolver.demandSources(dir, 'tx-2', { mode: 'sum' }).ids).toEqual(['d-inc2']);
      });
    });
  });

  it('F-1c: the Energy Usage report on the production day: days run 06:00 to 06:00 and add up to the hours of GET /energy/nodes', async () => {
    // An uneven load, so a 06:00 cut and a midnight cut give different kWh: Wh per minute of the two incomers, by day.
    // Tue 20 to Thu 22 Oct; 00:00 to 06:00 is 100, 300 and 900, the rest of each day 100. These readings are seeded
    // here, after every other check has run, so no other window holds them.
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT TIMESTAMPTZ '2026-10-19T19:00:00Z' + m.i * INTERVAL '1 minute', t.id, m.v, 0
           FROM (SELECT i, coalesce(sum(CASE WHEN (i - 1) % 1440 < 360
                                            THEN (ARRAY[100, 300, 900])[(i - 1) / 1440 + 1]
                                            ELSE 100 END)
                                    FILTER (WHERE i > 0) OVER (ORDER BY i), 0) AS v
                   FROM generate_series(0, 4320) AS i) AS m
           JOIN tag t ON t.device_id IN ('d-inc1', 'd-inc2') AND t.key = 'e_act_del'`,
      );
      await c.query(
        `SELECT ems_compute_energy('2026-10-19T00:00:00Z'::timestamptz, '2026-10-24T00:00:00Z'::timestamptz)`,
      );
      for (const cagg of ['energy_1h', 'energy_1d']) {
        await c.query(
          `CALL refresh_continuous_aggregate('${cagg}', '2026-10-01T00:00:00Z'::timestamptz, '2026-12-15T00:00:00Z'::timestamptz)`,
        );
      }
    } finally {
      await c.end();
    }
    const P = { from: '2026-10-20T06:00:00+05:00', to: '2026-10-22T06:00:00+05:00' };
    // both incomers: 1080 minutes of the day at 100 and the 360 minutes of the NEXT night
    const DAY_KWH = [300, 900].map((night) => (2 * (1080 * 100 + 360 * night)) / 1000);
    const expected = DAY_KWH[0]! + DAY_KWH[1]!;
    // the same two days cut at midnight hold the nights of 20 and 21 Oct: a different figure
    const midnightKwh = (2 * (2 * 1080 * 100 + 360 * (100 + 300))) / 1000;
    expect(expected).not.toBe(midnightKwh);

    const report = async (from: string, to: string, rollup: 'day' | 'month') => {
      const r = await call('POST', '/reports/preview', {
        template: 'energy_usage',
        sources: [],
        period: 'custom',
        from,
        to,
        rollup,
      });
      expect(r.status).toBe(200);
      return r.body;
    };
    const hours = await energy({ ...P }, 'hour');
    const preview = await report(P.from, P.to, 'day');
    expect(preview.meta.periodText).toBe('20 Oct 2026 06:00 to 22 Oct 2026 06:00 (Pakistan Time)');
    expect(preview.table.rows.map((r: unknown[]) => r[0])).toEqual(['20 Oct', '21 Oct']);
    const total = preview.table.totalRow?.[1] as number;
    close(total, nodeOf(hours, 'plant').total!, 0);
    close(total, expected, 0);
    (preview.table.rows as number[][]).forEach((row, i) => close(row[1]!, DAY_KWH[i]!, 0));
    // one production month holds both days
    const month = await report(P.from, P.to, 'month');
    close(month.table.totalRow?.[1] as number, expected, 0);
    // a range entered between midnights is cut at midnight, as before
    const midnight = await report('2026-10-20T00:00:00+05:00', '2026-10-22T00:00:00+05:00', 'day');
    expect(midnight.meta.periodText).toBe('20 Oct 2026 to 21 Oct 2026 (Pakistan Time)');
    close(midnight.table.totalRow?.[1] as number, midnightKwh, 0);
  });
});
