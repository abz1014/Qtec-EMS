import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

// Fixture devices on s1: mtr-10 (enabled), mtr-11 (disabled), empty-1 (enabled); added below:
// h-a, h-b (enabled, s1), and ox-1 on site s2.
const node = (
  id: string,
  parentId: string | null,
  kind: string,
  extra: Record<string, unknown> = {},
) => ({ id, parentId, kind, name: `Name ${id}`, ...extra });

const DOC = {
  siteId: 's1',
  nodes: [
    node('plant', null, 'site'),
    node('incomer', 'plant', 'meter', { deviceId: 'mtr-10', isTotal: true }),
    node('area-1', 'plant', 'area'),
    node('feeder-1', 'area-1', 'feeder'),
    node('m-a', 'feeder-1', 'meter', { deviceId: 'h-a' }),
    node('m-old', 'area-1', 'meter', { deviceId: 'mtr-11' }), // disabled device -> retired
  ],
};

describe('hierarchy e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(`INSERT INTO site (id, name) VALUES ('s2', 'Other site')`);
      await c.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled) VALUES
           ('h-a', 's1', 'Hier A', 'generic', 40, 'tcp1', true),
           ('h-b', 's1', 'Hier B', 'generic', 41, 'tcp1', true),
           ('ox-1', 's2', 'Other', 'generic', 42, 'tcp1', true)`,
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
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  const call = async (
    method: 'GET' | 'PUT',
    url: string,
    opts: { body?: unknown; ifMatch?: string } = {},
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): Promise<{ status: number; body: any; etag?: string }> => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...(opts.ifMatch === undefined ? {} : { 'if-match': opts.ifMatch }),
        ...(opts.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      payload: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    return {
      status: res.statusCode,
      body: res.json(),
      etag: res.headers.etag as string | undefined,
    };
  };

  const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

  it('GET before any save: empty tree, enabled devices are unassigned', async () => {
    const r = await call('GET', '/hierarchy?siteId=s1');
    expect(r.status).toBe(200);
    expect(r.etag).toBe('"0"');
    expect(r.body).toMatchObject({ siteId: 's1', revision: 0, nodes: [], retired: [] });
    expect(ids(r.body.unassigned)).toEqual(['empty-1', 'h-a', 'h-b', 'mtr-10']); // not disabled mtr-11, not s2's
  });

  it('GET without siteId is ambiguous with two sites; unknown site is 404', async () => {
    expect((await call('GET', '/hierarchy')).status).toBe(400);
    expect((await call('GET', '/hierarchy?siteId=nope')).status).toBe(404);
  });

  it('PUT needs If-Match (428), a number (400) and the current revision (409)', async () => {
    expect((await call('PUT', '/hierarchy', { body: DOC })).status).toBe(428);
    expect((await call('PUT', '/hierarchy', { body: DOC, ifMatch: 'abc' })).status).toBe(400);
    const stale = await call('PUT', '/hierarchy', { body: DOC, ifMatch: '5' });
    expect(stale.status).toBe(409);
    expect(stale.body.details).toEqual({ currentRevision: 0 });
  });

  it('PUT then GET round-trips, rebuilds paths and computes unassigned/retired', async () => {
    const put = await call('PUT', '/hierarchy', { body: DOC, ifMatch: '0' });
    expect(put.status).toBe(200);
    const rev1 = put.body.revision as number;
    expect(rev1).toBeGreaterThan(0);
    expect(put.etag).toBe(`"${rev1}"`);

    const got = await call('GET', '/hierarchy?siteId=s1');
    expect(got.body).toEqual(put.body);
    expect(
      got.body.nodes.map((n: { id: string; path: string; depth: number }) => [
        n.id,
        n.path,
        n.depth,
      ]),
    ).toEqual([
      ['plant', '/plant/', 0],
      ['incomer', '/plant/incomer/', 1],
      ['area-1', '/plant/area-1/', 1],
      ['feeder-1', '/plant/area-1/feeder-1/', 2],
      ['m-a', '/plant/area-1/feeder-1/m-a/', 3],
      ['m-old', '/plant/area-1/m-old/', 2],
    ]);
    expect(ids(got.body.unassigned)).toEqual(['empty-1', 'h-b']);
    expect(got.body.retired).toEqual([
      {
        id: 'mtr-11',
        name: 'Meter 11',
        enabled: false,
        nodeId: 'm-old',
        retiredAt: null, // retired with no known date (OD-05)
      },
    ]);

    // The GET document can be sent back unchanged (derived keys are ignored): no new revision.
    const again = await call('PUT', '/hierarchy', {
      body: { siteId: 's1', nodes: got.body.nodes },
      ifMatch: String(rev1),
    });
    expect(again.status).toBe(200);
    expect(again.body.revision).toBe(rev1);
  });

  it('a changed save creates a new revision; a stale If-Match then gets 409 and changes nothing', async () => {
    const before = (await call('GET', '/hierarchy?siteId=s1')).body;
    const edited = {
      siteId: 's1',
      nodes: [...DOC.nodes, node('m-b', 'feeder-1', 'meter', { deviceId: 'h-b' })],
    };
    const ok = await call('PUT', '/hierarchy', { body: edited, ifMatch: String(before.revision) });
    expect(ok.status).toBe(200);
    expect(ok.body.revision).toBeGreaterThan(before.revision);
    expect(ids(ok.body.unassigned)).toEqual(['empty-1']);

    const stale = await call('PUT', '/hierarchy', { body: DOC, ifMatch: String(before.revision) });
    expect(stale.status).toBe(409);
    expect(stale.body.details.currentRevision).toBe(ok.body.revision);
    expect((await call('GET', '/hierarchy?siteId=s1')).body).toEqual(ok.body);
  });

  it('revision history: newest first, detail returns a re-PUTable doc', async () => {
    const list = await call('GET', '/hierarchy/revisions?siteId=s1');
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(2);
    expect(list.body[0].revision).toBeGreaterThan(list.body[1].revision);
    expect(list.body[0]).toMatchObject({ createdBy: 'dev' });
    expect(list.body[0].sha256).toMatch(/^[0-9a-f]{64}$/);

    const first = await call('GET', `/hierarchy/revisions/${list.body[1].revision}?siteId=s1`);
    expect(first.status).toBe(200);
    expect(first.body.doc.nodes).toHaveLength(DOC.nodes.length);
    expect((await call('GET', '/hierarchy/revisions/999999?siteId=s1')).status).toBe(404);

    // Roll back by saving the old doc against the current revision.
    const cur = (await call('GET', '/hierarchy?siteId=s1')).body.revision;
    const back = await call('PUT', '/hierarchy', { body: first.body.doc, ifMatch: String(cur) });
    expect(back.status).toBe(200);
    expect(back.body.revision).toBeGreaterThan(cur);
    expect(back.body.nodes).toHaveLength(DOC.nodes.length);
    expect((await call('GET', '/hierarchy/revisions?siteId=s1&limit=1')).body).toHaveLength(1);
  });

  it('records an audit event per changed save', async () => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      const r = await c.query(
        `SELECT count(*)::int AS n FROM app.audit_event WHERE action = 'hierarchy.save'`,
      );
      expect(r.rows[0].n).toBe(3);
    } finally {
      await c.end();
    }
  });

  it('rejects rule violations with 422 and a list of issues, writing nothing', async () => {
    const cur = (await call('GET', '/hierarchy?siteId=s1')).body;
    const bad = {
      siteId: 's1',
      nodes: [
        node('plant', null, 'site'),
        node('second', null, 'site'),
        node('a', 'plant', 'area'),
        node('f', 'a', 'area', { isTotal: true }),
        node('mx', 'plant', 'meter'),
        node('my', 'plant', 'meter', { deviceId: 'ox-1' }), // other site
        node('cy1', 'cy2', 'area'),
        node('cy2', 'cy1', 'area'),
      ],
    };
    const r = await call('PUT', '/hierarchy', { body: bad, ifMatch: String(cur.revision) });
    expect(r.status).toBe(422);
    const codes = r.body.details.issues.map((i: { code: string }) => i.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'multiple_roots',
        'total_not_meter',
        'meter_needs_device',
        'unknown_device',
        'cycle',
      ]),
    );
    expect((await call('GET', '/hierarchy?siteId=s1')).body).toEqual(cur);
  });

  it('rejects a malformed body with 400 and an unknown site with 404', async () => {
    const cur = (await call('GET', '/hierarchy?siteId=s1')).body.revision;
    const r = await call('PUT', '/hierarchy', {
      body: { siteId: 's1', nodes: [{ id: 'a b', parentId: null, kind: 'site', name: 'x' }] },
      ifMatch: String(cur),
    });
    expect(r.status).toBe(400);
    const nf = await call('PUT', '/hierarchy', {
      body: { siteId: 'nope', nodes: [] },
      ifMatch: '0',
    });
    expect(nf.status).toBe(404);
  });

  it('two concurrent saves from the same revision: exactly one wins', async () => {
    const cur = (await call('GET', '/hierarchy?siteId=s2')).body.revision;
    const mk = (name: string) => ({
      siteId: 's2',
      nodes: [{ ...node('root2', null, 'site'), name }],
    });
    const [a, b] = await Promise.all([
      call('PUT', '/hierarchy', { body: mk('One'), ifMatch: String(cur) }),
      call('PUT', '/hierarchy', { body: mk('Two'), ifMatch: String(cur) }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });
});

describe('hierarchy e2e: supply, transformer, icon and ratings', () => {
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
           ('d-inc', 's1', 'Incomer', 'generic', 60, 'tcp1', true),
           ('d-f1', 's1', 'Feeder one', 'generic', 61, 'tcp1', true)`,
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES
           ('d-inc', 'e_import', 'Wh', true), ('d-f1', 'e_import', 'Wh', true)`,
      );
      // Karachi day 2025-03-11 (19:00Z .. 19:00Z): +10 / +6 Wh per minute.
      for (const [dev, rate] of [
        ['d-inc', 10],
        ['d-f1', 6],
      ] as const) {
        await c.query(
          `INSERT INTO counter_reading (time, tag_id, value, quality)
           SELECT TIMESTAMPTZ '2025-03-10T19:00:00Z' + i * INTERVAL '1 minute', t.id,
                  1000 + $2::int * i, 0
             FROM generate_series(0, 1440) AS i
             CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = $1 AND key = 'e_import') t`,
          [dev, rate],
        );
      }
      await c.query(
        `SELECT ems_compute_energy('2025-03-10T00:00:00Z'::timestamptz, '2025-03-14T00:00:00Z'::timestamptz)`,
      );
      for (const cagg of ['energy_1h', 'energy_1d']) {
        await c.query(
          `CALL refresh_continuous_aggregate('${cagg}', '2025-03-01T00:00:00Z'::timestamptz, '2025-03-20T00:00:00Z'::timestamptz)`,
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
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  const call = async (
    method: 'GET' | 'PUT',
    url: string,
    opts: { body?: unknown; ifMatch?: string } = {},
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): Promise<{ status: number; body: any }> => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...(opts.ifMatch === undefined ? {} : { 'if-match': opts.ifMatch }),
        ...(opts.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      payload: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    return { status: res.statusCode, body: res.json() };
  };
  const DAY1 = 'from=2025-03-10T19:00:00Z&to=2025-03-11T19:00:00Z&grain=day&tagKey=e_import';
  const BASE = [
    node('plant', null, 'site'),
    node('incomer', 'plant', 'meter', { deviceId: 'd-inc', isTotal: true, icon: 'building' }),
    node('feed-1', 'plant', 'feeder', { icon: 'pump' }),
    node('f1-meter', 'feed-1', 'meter', { deviceId: 'd-f1', icon: 'motor' }),
  ];
  // The mockup layout: site -> Utility 11 kV -> Transformer -> incomer and the existing children.
  const NESTED = [
    node('plant', null, 'site'),
    node('utility', 'plant', 'supply', { ratingKv: 11 }),
    node('tx-1', 'utility', 'transformer', { ratingKv: 0.4, ratingKva: 1600, icon: 'generic' }),
    node('incomer', 'tx-1', 'meter', { deviceId: 'd-inc', isTotal: true, icon: 'building' }),
    node('feed-1', 'tx-1', 'feeder', { icon: 'pump' }),
    node('f1-meter', 'feed-1', 'meter', { deviceId: 'd-f1', icon: 'motor' }),
  ];
  const WITH_SUPPLY = NESTED;
  const revision = async () => (await call('GET', '/hierarchy?siteId=s1')).body.revision as number;

  const totalsUnchanged = async () => {
    // Save the plain tree, capture, then the nested mockup layout, compare.
    const plain = await call('PUT', '/hierarchy', {
      body: { siteId: 's1', nodes: BASE },
      ifMatch: String(await revision()),
    });
    expect(plain.status).toBe(200);
    const energyPlain = await call('GET', `/energy/nodes?${DAY1}`);
    const balancePlain = await call('GET', `/nodes/plant/energy-balance?${DAY1}`);
    expect(energyPlain.status).toBe(200);
    expect(balancePlain.status).toBe(200);
    const plantPlain = energyPlain.body.nodes.find((n: { nodeId: string }) => n.nodeId === 'plant');
    expect(plantPlain).toMatchObject({ basis: 'total_meter', total: 14.4 });

    const nested = await call('PUT', '/hierarchy', {
      body: { siteId: 's1', nodes: NESTED },
      ifMatch: String(plain.body.revision),
    });
    expect(nested.status).toBe(200);
    const energyWith = await call('GET', `/energy/nodes?${DAY1}`);
    const balanceWith = await call('GET', `/nodes/plant/energy-balance?${DAY1}`);

    // The diagram nodes are listed as unmeasured (no energy, no total); every metered node has the
    // same figures as before (only its parentId differs: it now hangs under the transformer).
    type N = { nodeId: string; kind: string; parentId: string | null };
    const isDiagram = (n: N) => n.kind === 'supply' || n.kind === 'transformer';
    const diagram = energyWith.body.nodes.filter(isDiagram);
    expect(diagram.map((n: N) => n.nodeId).sort()).toEqual(['tx-1', 'utility']);
    for (const n of diagram) {
      expect(n).toMatchObject({ basis: 'unmeasured', total: null, unmeteredTotal: null });
    }
    const figures = (nodes: Array<N & Record<string, unknown>>) =>
      nodes
        .filter((n) => !isDiagram(n))
        .map(({ parentId: _p, ...rest }) => rest)
        .sort((a, b) => (a.nodeId < b.nodeId ? -1 : 1));
    expect(figures(energyWith.body.nodes)).toEqual(figures(energyPlain.body.nodes));
    expect(energyWith.body.devices).toEqual(energyPlain.body.devices);
    expect(balanceWith.body).toEqual(balancePlain.body);
    // The meters under the transformer count exactly once for the site.
    expect(energyWith.body.nodes.find((n: N) => n.nodeId === 'plant')).toMatchObject({
      basis: 'total_meter',
      total: 14.4,
      childrenTotal: 8.64,
    });
    // A transformer cannot be balanced.
    expect((await call('GET', `/nodes/tx-1/energy-balance?${DAY1}`)).status).toBe(400);
  };

  it('stores and reads back supply, transformer, ratings and icons; the revision doc keeps them', async () => {
    const put = await call('PUT', '/hierarchy', {
      body: { siteId: 's1', nodes: WITH_SUPPLY },
      ifMatch: '0',
    });
    expect(put.status).toBe(200);
    const byId = (id: string) => put.body.nodes.find((n: { id: string }) => n.id === id);
    expect(byId('utility')).toMatchObject({ kind: 'supply', ratingKv: 11, deviceId: null });
    expect(byId('utility').ratingKva).toBeUndefined();
    expect(byId('tx-1')).toMatchObject({
      kind: 'transformer',
      parentId: 'utility',
      ratingKv: 0.4,
      ratingKva: 1600,
      icon: 'generic',
    });
    expect(byId('incomer').icon).toBe('building');
    expect(byId('feed-1').icon).toBe('pump');
    expect(byId('plant').icon).toBeUndefined();
    expect((await call('GET', '/hierarchy?siteId=s1')).body).toEqual(put.body);

    // Sending the GET document back unchanged is a no-op (stable hash incl. the new fields).
    const again = await call('PUT', '/hierarchy', {
      body: { siteId: 's1', nodes: put.body.nodes },
      ifMatch: String(put.body.revision),
    });
    expect(again.body.revision).toBe(put.body.revision);

    const detail = await call('GET', `/hierarchy/revisions/${put.body.revision}?siteId=s1`);
    const tx = detail.body.doc.nodes.find((n: { id: string }) => n.id === 'tx-1');
    expect(tx).toMatchObject({ ratingKv: 0.4, ratingKva: 1600, icon: 'generic' });
  });

  it('rejects ratings on the wrong kind and meters under a transformer with 422', async () => {
    const cur = String(await revision());
    const ratingOnMeter = await call('PUT', '/hierarchy', {
      body: {
        siteId: 's1',
        nodes: [
          ...BASE.slice(0, 3),
          node('f1-meter', 'feed-1', 'meter', { deviceId: 'd-f1', ratingKv: 11 }),
        ],
      },
      ifMatch: cur,
    });
    expect(ratingOnMeter.status).toBe(422);
    expect(ratingOnMeter.body.details.issues.map((i: { code: string }) => i.code)).toContain(
      'rating_not_allowed',
    );
    const kvaOnSupply = await call('PUT', '/hierarchy', {
      body: {
        siteId: 's1',
        nodes: [...BASE, node('utility', 'plant', 'supply', { ratingKva: 5 })],
      },
      ifMatch: cur,
    });
    expect(kvaOnSupply.status).toBe(422);
    expect(kvaOnSupply.body.details.issues.map((i: { code: string }) => i.code)).toContain(
      'rating_not_allowed',
    );

    const txUnderSite = await call('PUT', '/hierarchy', {
      body: { siteId: 's1', nodes: [...BASE, node('tx-1', 'plant', 'transformer')] },
      ifMatch: cur,
    });
    expect(txUnderSite.status).toBe(422);
    expect(txUnderSite.body.details.issues.map((i: { code: string }) => i.code)).toContain(
      'bad_nesting',
    );
    const supplyUnderArea = await call('PUT', '/hierarchy', {
      body: {
        siteId: 's1',
        nodes: [...BASE, node('ar', 'plant', 'area'), node('utility', 'ar', 'supply')],
      },
      ifMatch: cur,
    });
    expect(supplyUnderArea.status).toBe(422);
    // Metered nodes under a transformer are valid (mockup layout).
    const ok = await call('PUT', '/hierarchy', {
      body: { siteId: 's1', nodes: NESTED },
      ifMatch: cur,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.nodes.find((n: { id: string }) => n.id === 'incomer')).toMatchObject({
      parentId: 'tx-1',
      path: '/plant/utility/tx-1/incomer/',
    });
    // Rolled back so the next tests start from the stored document of the first test.
    // Out-of-range ratings are a 400 (schema), the DB CHECK is never reached.
    const zero = await call('PUT', '/hierarchy', {
      body: { siteId: 's1', nodes: [...BASE, node('utility', 'plant', 'supply', { ratingKv: 0 })] },
      ifMatch: cur,
    });
    expect(zero.status).toBe(400);
    expect(await revision()).toBe(ok.body.revision);
  });

  it('putting the incomer and feeders under supply -> transformer leaves node energy and balance totals unchanged', () =>
    totalsUnchanged());

  it('records an audit event for each changed save of these documents', async () => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      const r = await c.query(
        `SELECT count(*)::int AS n FROM app.audit_event WHERE action = 'hierarchy.save'`,
      );
      expect(r.rows[0].n).toBe(3);
    } finally {
      await c.end();
    }
  });
});

describe('hierarchy e2e with auth on', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'on' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  it('is not reachable without a session', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/hierarchy' })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/v1/hierarchy',
          headers: {
            'if-match': '0',
            'content-type': 'application/json',
            'x-ems-csrf': '1',
          },
          payload: '{"siteId":"s1","nodes":[]}',
        })
      ).statusCode,
    ).toBe(401);
  });
});

describe('hierarchy revision history past revision 9 and past the page limit', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  const SAVES = 55; // more than the default limit of 50

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    for (let n = 0; n < SAVES; n++) {
      const res = await app.inject({
        method: 'PUT',
        url: '/api/v1/hierarchy',
        headers: { 'if-match': String(n), 'content-type': 'application/json' },
        payload: JSON.stringify({
          siteId: 's1',
          nodes: [node('plant', null, 'site', { name: `Plant ${n}` })],
        }),
      });
      expect(res.statusCode).toBe(200);
    }
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  const revisions = async (query: string): Promise<number[]> => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/hierarchy/revisions?${query}` });
    expect(res.statusCode).toBe(200);
    return res.json<{ revision: number }[]>().map((r) => r.revision);
  };
  const down = (from: number, to: number) =>
    Array.from({ length: from - to + 1 }, (_, i) => from - i);

  it('lists the newest revisions first, by number', async () => {
    expect(await revisions('siteId=s1')).toEqual(down(SAVES, SAVES - 49));
    expect(await revisions('siteId=s1&limit=200')).toEqual(down(SAVES, 1));
  });

  it('pages older revisions with `before` without a gap', async () => {
    expect(await revisions(`siteId=s1&before=${SAVES - 49}&limit=200`)).toEqual(
      down(SAVES - 50, 1),
    );
    expect(await revisions('siteId=s1&before=12&limit=3')).toEqual([11, 10, 9]);
  });
});

describe('hierarchy e2e: breaker names and transformer windings', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled) VALUES
           ('h-a', 's1', 'Hier A', 'generic', 40, 'tcp1', true),
           ('h-b', 's1', 'Hier B', 'generic', 41, 'tcp1', true)`,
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
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  type Body = Record<string, unknown>;
  const get = async () =>
    (await app.inject({ method: 'GET', url: '/api/v1/hierarchy?siteId=s1' })).json<{
      revision: number;
      nodes: (Body & { id: string })[];
    }>();
  const put = async (nodes: unknown[]) => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: { 'if-match': String((await get()).revision), 'content-type': 'application/json' },
      payload: JSON.stringify({ siteId: 's1', nodes }),
    });
    return { status: res.statusCode, body: res.json() };
  };

  const FIELDS = ['breakerName', 'primaryWinding', 'secondaryWinding'];
  const PLAIN = [
    node('plant', null, 'site'),
    node('grid', 'plant', 'supply'),
    node('tx-1', 'grid', 'transformer'),
    node('area-1', 'tx-1', 'area'),
    node('feed-1', 'area-1', 'feeder'),
    node('m-a', 'feed-1', 'meter', { deviceId: 'h-a' }),
  ];
  const EXTRA: Record<string, Body> = {
    plant: { breakerName: 'Q0' },
    grid: { breakerName: 'QS' },
    'tx-1': { breakerName: 'Q1', primaryWinding: 'delta', secondaryWinding: 'star' },
    'area-1': { breakerName: 'Q2' },
    'feed-1': { breakerName: 'Q3' },
    'm-a': { breakerName: 'Q4' },
  };
  const withExtra = (extra: Record<string, Body>, over: Record<string, Body> = {}) =>
    PLAIN.map((n) => ({ ...n, ...extra[n.id], ...over[n.id] }));
  const fieldsOf = (nodes: (Body & { id: string })[]) =>
    Object.fromEntries(
      nodes
        .map((n) => [n.id, Object.fromEntries(FIELDS.filter((k) => k in n).map((k) => [k, n[k]]))])
        .filter(([, v]) => Object.keys(v as Body).length > 0),
    );

  it('saves and reads back all three; the revision doc holds them; the GET document is unchanged', async () => {
    const plain = await put(PLAIN);
    expect(plain.status).toBe(200);
    expect(fieldsOf(plain.body.nodes)).toEqual({});

    const saved = await put(withExtra(EXTRA));
    expect(saved.status).toBe(200);
    expect(saved.body.revision).toBeGreaterThan(plain.body.revision);
    const got = await get();
    expect(fieldsOf(got.nodes)).toEqual(EXTRA);

    const rev = await app.inject({
      method: 'GET',
      url: `/api/v1/hierarchy/revisions/${got.revision}?siteId=s1`,
    });
    expect(fieldsOf(rev.json().doc.nodes)).toEqual(EXTRA);

    const again = await put(got.nodes);
    expect(again.status).toBe(200);
    expect(again.body.revision).toBe(got.revision);
  });

  it('stores a name trimmed, takes one winding alone, and removes what is left out', async () => {
    const trimmed = await put(
      withExtra({
        'area-1': { breakerName: '  Q 2  ' },
        'tx-1': { secondaryWinding: 'star' },
      }),
    );
    expect(trimmed.status).toBe(200);
    expect(fieldsOf((await get()).nodes)).toEqual({
      'area-1': { breakerName: 'Q 2' },
      'tx-1': { secondaryWinding: 'star' },
    });

    expect((await put(PLAIN)).status).toBe(200);
    expect(fieldsOf((await get()).nodes)).toEqual({});
  });

  it('keeps the name of a meter node when only its device changes', async () => {
    expect((await put(withExtra({ 'm-a': { breakerName: 'Q4' } }))).status).toBe(200);
    const swapped = (await get()).nodes.map((n) =>
      n.id === 'm-a' ? { ...n, deviceId: 'h-b' } : n,
    );
    expect((await put(swapped)).status).toBe(200);
    expect((await get()).nodes.find((n) => n.id === 'm-a')).toMatchObject({
      deviceId: 'h-b',
      breakerName: 'Q4',
    });
  });

  it.each([
    ['an empty name', 'area-1', { breakerName: '' }],
    ['a blank name', 'area-1', { breakerName: '   ' }],
    ['17 characters', 'area-1', { breakerName: 'Q'.repeat(17) }],
    ['a control character', 'area-1', { breakerName: 'Q\u00011' }],
    ['the winding "wye"', 'tx-1', { primaryWinding: 'wye' }],
  ])('answers 400 for %s and writes nothing', async (_what, id, extra) => {
    const cur = await get();
    expect((await put(withExtra({}, { [id]: extra }))).status).toBe(400);
    expect(await get()).toEqual(cur);
  });

  it('answers 422 for a winding on a supply and writes nothing', async () => {
    const cur = await get();
    const r = await put(withExtra({}, { grid: { primaryWinding: 'delta' } }));
    expect(r.status).toBe(422);
    expect(r.body.details.issues).toEqual([
      expect.objectContaining({ code: 'winding_not_allowed', nodeId: 'grid' }),
    ]);
    expect(await get()).toEqual(cur);
  });
});
