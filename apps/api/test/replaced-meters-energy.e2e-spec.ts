import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { NodeEnergyService } from '../src/hierarchy/node-energy.service';
import { OverviewService } from '../src/overview/overview.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/**
 * Replaced meters in the energy readers (F-11, R5-2). The links go straight into the database. Every meter sends all
 * day, before and after its time at the place too, with its own steady load: `a` and `b` 60 kW (1 kWh a minute),
 * `c` 180 kW, `x` (a feeder that is never replaced) 30 kW.
 */
describe('replaced meters: energy readers', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let db: Client;

  const RATE: Record<string, number> = { a: 1, b: 1, c: 3, x: 0.5 };
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  const DATA_FROM = Date.parse('2026-11-09T00:00:00Z');
  const DATA_TO = Date.parse('2026-11-12T00:00:00Z');
  /** `h:mm` of 10 November 2026, UTC. */
  const t = (time: string) => `2026-11-10T${time.padStart(5, '0')}:00.000Z`;
  const iso = (ms: number) => new Date(ms).toISOString();

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    await db.query(
      `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    let unit = 1;
    for (const id of ['a', 'b', 'c', 'x', 'u', 'v']) {
      await db.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ($1, 's1', $1, 'generic', $2, 'tcp1', true)`,
        [id, unit++],
      );
      await db.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ($1, 'e_act_del', $2, true)`,
        // b counts in kWh: its parts are added to the others in its own unit
        [id, id === 'b' ? 'kWh' : 'Wh'],
      );
    }
    for (const id of Object.keys(RATE))
      await db.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT $1::timestamptz + i * INTERVAL '1 minute', t.id, i * $3::numeric, 0
           FROM tag t CROSS JOIN generate_series(0, $4::int) AS i WHERE t.device_id = $2`,
        [iso(DATA_FROM), id, RATE[id]! * (id === 'b' ? 1 : 1000), (DATA_TO - DATA_FROM) / MIN],
      );
    // reactive energy: `a` counts it in VARh, `b` in kvarh; `p_total` is what says since when a meter measures
    for (const [id, unit, step] of [
      ['a', 'VARh', 1000],
      ['b', 'kvarh', 1],
    ] as const) {
      await db.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES
           ($1, 'e_react_del', '${unit}', true), ($1, 'p_total', 'kW', false)`,
        [id],
      );
      await db.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT $1::timestamptz + i * INTERVAL '1 minute', t.id, i * $3::numeric, 0
           FROM tag t CROSS JOIN generate_series(0, $4::int) AS i
          WHERE t.device_id = $2 AND t.key = 'e_react_del'`,
        [iso(DATA_FROM), id, step, (DATA_TO - DATA_FROM) / MIN],
      );
    }
    // `u` is silent for nine days: a gap too long to be spread over its hours
    await db.query(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT r.at, t.id, r.value, 0 FROM tag t CROSS JOIN (VALUES
         ('2026-10-20T00:00:00Z'::timestamptz, 0), ('2026-10-20T00:01:00Z', 1000), ('2026-10-29T00:00:00Z', 501000))
         AS r(at, value) WHERE t.device_id = 'u'`,
    );
    await db.query(`UPDATE ems_gap_spread_setting SET effective_from = '2000-01-01+00'`);
    await db.query(
      `SELECT ems_compute_energy('2026-10-19T00:00:00Z'::timestamptz, '2026-11-13T00:00:00Z'::timestamptz)`,
    );
    for (const cagg of ['energy_1h', 'energy_1d'])
      await db.query(
        `CALL refresh_continuous_aggregate('${cagg}', '2026-10-01T00:00:00Z'::timestamptz, '2026-12-01T00:00:00Z'::timestamptz)`,
      );

    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await db?.end();
    await fixture?.drop();
  });

  /** Site, one area; in it the incomer `current` as its total meter and the feeder `x`. */
  const tree = async (current: string, beside: string | null = null) => {
    await db.query(`DELETE FROM app.hierarchy_node WHERE site_id = 's1'`);
    const node = (id: string, parent: string | null, kind: string, meter: string | null = null) =>
      db.query(
        `INSERT INTO app.hierarchy_node (site_id, id, parent_id, kind, name, device_id, is_total, path, depth)
         VALUES ('s1', $1, $2, $3, $1, $4, $5, $6, $7)`,
        [id, parent, kind, meter, id === 'incomer', `/s1/${parent ?? ''}/${id}/`, parent ? 2 : 0],
      );
    await node('root', null, 'site');
    await node('main', 'root', 'area');
    await node('incomer', 'main', 'meter', current);
    await node('feeder', 'main', 'meter', 'x');
    if (beside) await node('left', 'main', 'meter', beside);
  };

  type Link = [old: string, next: string, end: string, start: string];
  /** Old meters are also retired at their end, as saving a link will do. */
  const links = async (rows: Link[], retire = true) => {
    await db.query('DELETE FROM app.meter_replacement');
    await db.query(`UPDATE device SET enabled = true WHERE site_id = 's1'`);
    for (const [oldId, newId, end, start] of rows) {
      await db.query(
        `INSERT INTO app.meter_replacement (id, site_id, node_id, old_device_id, new_device_id, old_end_at, new_start_at)
         VALUES (gen_random_uuid(), 's1', 'incomer', $1, $2, $3, $4)`,
        [oldId, newId, end, start],
      );
      if (!retire) continue;
      await db.query(`UPDATE device SET enabled = false WHERE id = $1`, [oldId]);
      await db.query(`DELETE FROM app.device_retirement WHERE device_id = $1`, [oldId]);
      await db.query(`INSERT INTO app.device_retirement (device_id, retired_at) VALUES ($1, $2)`, [
        oldId,
        end,
      ]);
    }
  };

  const get = async (url: string) => {
    const res = await app.inject({ method: 'GET', url: `/api/v1${url}` });
    expect(res.statusCode).toBe(200);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return res.json() as any;
  };
  const range = (from: string, to: string) => `from=${from}&to=${to}`;
  const nodes = (from: string, to: string, grain = 'hour') =>
    get(`/energy/nodes?grain=${grain}&${range(from, to)}`);
  const one = async (device: string, from: string, to: string, grain = 'hour') =>
    (await get(`/energy?deviceId=${device}&tagKey=e_act_del&grain=${grain}&${range(from, to)}`))
      .tags[0];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const totalOf = (r: any, nodeId: string) =>
    r.nodes.find((n: { nodeId: string }) => n.nodeId === nodeId).total;
  const hourAt10 = () => [t('10:00'), t('11:00')] as const;

  it('golden: 60 kW, the old meter ends 10:30, the new one starts 10:50: 40 kWh in 40 of 60 minutes', async () => {
    await tree('b');
    await links([['a', 'b', t('10:30'), t('10:50')]]);
    const [from, to] = hourAt10();
    const r = await nodes(from, to);
    // one total for the site, not 60 or 120
    expect([totalOf(r, 'incomer'), totalOf(r, 'main'), totalOf(r, 'root')]).toEqual([40, 40, 40]);
    const b = r.devices.find((d: { deviceId: string }) => d.deviceId === 'b');
    expect(b.series).toMatchObject([
      { ts: from, minutes: 40, expectedMinutes: 60, complete: false, energyKwh: 40 },
    ]);
    expect(b.coverage).toBeCloseTo(40 / 60, 4);
    // the new meter by id is the place; the old one by id is only itself, up to its end
    expect((await one('b', from, to)).series).toMatchObject([
      { energy: '40', minutes: 40, expectedMinutes: 60, complete: false },
    ]);
    expect((await one('a', from, to)).series).toMatchObject([
      { energy: '30000', minutes: 30, expectedMinutes: 30, complete: true },
    ]);

    const balance = await get(`/nodes/main/energy-balance?grain=hour&${range(from, to)}`);
    expect(balance.series).toMatchObject([{ incomerKwh: 40, childrenKwh: 30, residualKwh: 10 }]);

    const hours = await app.get(NodeEnergyService).dataHours({
      tagKey: 'e_act_del',
      deviceIds: ['b'],
      from: new Date(from),
      to: new Date(to),
      places: true,
    });
    expect(hours.map((h) => h.minutes)).toEqual([40]);

    const overview = app.get(OverviewService) as unknown as {
      todayEnergy(ids: string[], now: Date): Promise<Map<string, { kwh: number }>>;
    };
    // the production day began at 01:00 UTC: 570 minutes of a, then 850 of b from 10:50 to its end
    const today = await overview.todayEnergy(['b'], new Date(t('12:00')));
    expect(today.get('b')).toEqual({ kwh: 1420, complete: false });

    const average = await get(`/energy/average?deviceId=b&unit=hour&${range(from, to)}`);
    expect(average).toMatchObject({ periodUnits: 1 });
    expect(average.dataUnits).toBeCloseTo(40 / 60, 6);
  });

  it('node energy without `places` (as cost and server-made reports ask) counts the new meter in full', async () => {
    await tree('b');
    await links([['a', 'b', t('10:30'), t('10:50')]]);
    const r = await app.get(NodeEnergyService).nodeEnergy({
      tagKey: 'e_act_del',
      from: new Date(t('10:00')),
      to: new Date(t('11:00')),
      grain: 'hour',
      deviceIds: ['b'],
    });
    expect(r.devices[0]!.total).toBe(60);
  });

  it('an old meter still switched on, or still with its own node, is not counted twice', async () => {
    const [from, to] = hourAt10();
    await tree('b');
    await links([['a', 'b', t('10:30'), t('10:50')]], false);
    let r = await nodes(from, to);
    expect(totalOf(r, 'root')).toBe(40);
    await tree('b', 'a');
    for (const retire of [true, false]) {
      await links([['a', 'b', t('10:30'), t('10:50')]], retire);
      r = await nodes(from, to);
      expect(totalOf(r, 'root')).toBe(40);
      const balance = await get(`/nodes/main/energy-balance?grain=hour&${range(from, to)}`);
      expect(balance.series).toMatchObject([{ incomerKwh: 40, childrenKwh: 30 }]);
    }
  });

  it('an old meter still switched on is not a second row beside the history of its place', async () => {
    const [from, to] = hourAt10();
    await tree('b', 'a');
    await links([['a', 'b', t('10:30'), t('10:50')]], false);
    const rows = (r: { devices: { total: number | null }[] }) =>
      r.devices.reduce((a, d) => a + (d.total ?? 0), 0);
    const site = await nodes(from, to);
    const two = site.devices.filter((d: { deviceId: string }) => ['a', 'b'].includes(d.deviceId));
    expect(rows({ devices: two })).toBe(totalOf(site, 'root'));
    const both = await get(`/energy/nodes?grain=hour&${range(from, to)}&deviceId=a,b`);
    expect(rows(both)).toBe(40);
    // asked for alone it is itself, up to its end
    expect(rows(await get(`/energy/nodes?grain=hour&${range(from, to)}&deviceId=a`))).toBe(30);
    // and today's energy on the overview the same way
    const overview = app.get(OverviewService) as unknown as {
      todayEnergy(ids: string[], now: Date): Promise<Map<string, { kwh: number }>>;
    };
    const today = await overview.todayEnergy(['a', 'b'], new Date(t('12:00')));
    expect([...today.keys()]).toEqual(['b']);
  });

  it('a chain asked without its current meter keeps the rows of the old ones', async () => {
    const [from, to] = hourAt10();
    await tree('c');
    await links([
      ['a', 'b', t('10:20'), t('10:20')],
      ['b', 'c', t('10:40'), t('10:40')],
    ]);
    const rows = async (ids: string) => {
      const r = await get(`/energy/nodes?grain=hour&${range(from, to)}&deviceId=${ids}`);
      return Object.fromEntries(
        r.devices.map((d: { deviceId: string; total: number | null }) => [d.deviceId, d.total]),
      );
    };
    const [a, b, c] = [(await rows('a')).a, (await rows('b')).b, (await rows('c')).c];
    expect([a, b].every((v) => v > 0)).toBe(true);
    expect(c).toBeGreaterThan(a + b);
    expect(await rows('a,b')).toEqual({ a, b });
    expect(await rows('a,b,c')).toEqual({ a: null, b: null, c });
    expect(await rows('a,c')).toEqual({ a: null, c });
    expect(await rows('b,c')).toEqual({ b: null, c });
    const overview = app.get(OverviewService) as unknown as {
      todayEnergy(ids: string[], now: Date): Promise<Map<string, { kwh: number }>>;
    };
    const today = await overview.todayEnergy(['a', 'b'], new Date(t('12:00')));
    expect([...today.keys()].sort()).toEqual(['a', 'b']);
  });

  it('a place whose current meter is retired too keeps the old meter and stops at the date', async () => {
    await tree('b');
    await links([['a', 'b', t('10:30'), t('10:50')]]);
    await db.query(`UPDATE device SET enabled = false WHERE id = 'b'`);
    const window = [t('10:00'), t('12:00')] as const;
    // no date: the new meter counts for nothing, the old one still counts up to its end
    await db.query(`DELETE FROM app.device_retirement WHERE device_id = 'b'`);
    expect(totalOf(await nodes(...window), 'root')).toBe(30);
    await db.query(`INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('b', $1)`, [
      t('11:30'),
    ]);
    const r = await nodes(...window);
    expect(totalOf(r, 'root')).toBe(70);
    expect(
      r.devices
        .find((d: { deviceId: string }) => d.deviceId === 'b')
        .series.map((p: { minutes: number; expectedMinutes: number }) => [
          p.minutes,
          p.expectedMinutes,
        ]),
    ).toEqual([
      [40, 60],
      [30, 30],
    ]);
  });

  it('reactive energy in VARh and kvarh is added; units that cannot be added are named', async () => {
    await tree('b');
    await links([['a', 'b', t('10:30'), t('10:50')]]);
    const [from, to] = hourAt10();
    const url = `tagKey=e_react_del&grain=hour&${range(from, to)}`;
    const node = async () => get(`/energy/nodes?deviceId=b&${url}`);
    const single = async () => (await get(`/energy?deviceId=b&${url}`)).tags[0];
    expect((await node()).devices[0].total).toBe(40);
    expect((await single()).series).toMatchObject([{ energy: '40' }]);
    await db.query(`UPDATE tag SET unit = 'kWh' WHERE device_id = 'b' AND key = 'e_react_del'`);
    try {
      const r = await node();
      expect(r.devices[0].total).toBe(10);
      const warning =
        'the e_react_del of "a" is in VARh and cannot be added to kWh; it is not counted for "b"';
      expect(r.warnings).toContain(warning);
      expect((await single()).warnings).toEqual([warning]);
      expect((await nodes(from, to, 'hour&tagKey=e_react_del')).warnings).toContain(warning);
    } finally {
      await db.query(`UPDATE tag SET unit = 'kvarh' WHERE device_id = 'b' AND key = 'e_react_del'`);
    }
  });

  it('a meter that had not started in the period is not named for its unit', async () => {
    await tree('c');
    await links([
      ['a', 'b', t('1:00'), t('1:00')],
      ['b', 'c', t('2:00'), t('2:00')],
    ]);
    await db.query(`UPDATE tag SET unit = 'kvarh' WHERE device_id = 'b' AND key = 'e_act_del'`);
    try {
      const warnings = async (from: string, to: string) => (await one('c', from, to)).warnings;
      expect(await warnings('2026-11-09T10:00:00Z', '2026-11-09T11:00:00Z')).toBeUndefined();
      expect(await warnings('2026-11-09T23:00:00Z', t('1:00'))).toBeUndefined();
      expect(await warnings(t('1:00'), t('3:00'))).toHaveLength(1);
    } finally {
      await db.query(`UPDATE tag SET unit = 'kWh' WHERE device_id = 'b' AND key = 'e_act_del'`);
    }
  });

  const sample = (device: string) =>
    db.query(
      `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
       SELECT $2::timestamptz, id, 1, 1, 1, 1, 1, 0 FROM tag WHERE device_id = $1 AND key = 'p_total'`,
      [device, iso(DATA_FROM)],
    );
  /** Two days of which the first has no data at all; the meter changes on the second, without a gap. */
  const shareOfB = async () => {
    const change = iso(DATA_FROM + 12 * HOUR);
    const r = await nodes(iso(DATA_FROM - DAY), iso(DATA_FROM + DAY), 'hour');
    return { change, b: r.devices.find((d: { deviceId: string }) => d.deviceId === 'b') };
  };

  it('an old meter switched on again does not move the start of its place', async () => {
    await tree('b');
    await sample('a');
    try {
      const at = iso(DATA_FROM + 12 * HOUR);
      await links([['a', 'b', at, at]], false);
      await db.query(`UPDATE device SET enabled_at = $1 WHERE id = 'a'`, [iso(DATA_TO)]);
      expect((await shareOfB()).b.coverage).toBe(1);
      // asked for alone it is judged, and said to be counted, up to its end only
      const window = [iso(DATA_FROM - DAY), iso(DATA_FROM + DAY)] as const;
      const a = (await get(`/energy/nodes?deviceId=a&grain=hour&${range(...window)}`)).devices[0];
      expect([a.countedUntil, a.coverage]).toEqual([at, 1]);
    } finally {
      await db.query('DELETE FROM sample_1m');
      await db.query(`UPDATE device SET enabled_at = NULL WHERE id = 'a'`);
    }
  });

  it('a place whose oldest meter has no analog reading is measured from the next one', async () => {
    await tree('b');
    await sample('b');
    try {
      const at = iso(DATA_FROM + 12 * HOUR);
      await links([['a', 'b', at, at]]);
      expect((await shareOfB()).b.coverage).toBe(1);
    } finally {
      await db.query('DELETE FROM sample_1m');
    }
  });

  it('a switched-on old meter with its own node is named, not silently left out', async () => {
    await tree('b', 'a');
    await links([['a', 'b', t('10:30'), t('10:50')]], false);
    const said =
      '"a" was replaced on 10 Nov 15:30; what it measured after that is not counted at "left".';
    const [from, to] = hourAt10();
    expect((await nodes(from, to)).warnings).toContain(said);
    const balance = async (node: string) =>
      (await get(`/nodes/${node}/energy-balance?grain=hour&${range(from, to)}`)).warnings;
    // the screens show the first warning only: what stops a residual comes first
    await db.query(`UPDATE app.hierarchy_node SET is_total = false WHERE id = 'incomer'`);
    const unmetered = await balance('main');
    expect(unmetered[0]).toContain('no total meter');
    expect(unmetered).toContain(said);
    await db.query(`UPDATE app.hierarchy_node SET is_total = true WHERE id = 'incomer'`);
    expect(await balance('main')).toContain(said);
    // the spare is the only child of its parent
    await db.query(`UPDATE app.hierarchy_node SET parent_id = 'root' WHERE id = 'main'`);
    await db.query(
      `INSERT INTO app.hierarchy_node (site_id, id, parent_id, kind, name, device_id, is_total, path, depth)
       VALUES ('s1', 'spares', 'root', 'area', 'spares', NULL, false, '/s1/root/spares/', 1)`,
    );
    await db.query(`UPDATE app.hierarchy_node SET parent_id = 'spares' WHERE id = 'left'`);
    expect(await balance('spares')).toEqual([said]);
    // before the change there is nothing to say
    expect((await nodes(t('08:00'), t('09:00'))).warnings).toEqual([]);
    // used under the same id and retired later: what it measured until then is still left out
    await db.query(`UPDATE device SET enabled = false WHERE id = 'a'`);
    await db.query(`DELETE FROM app.device_retirement WHERE device_id = 'a'`);
    await db.query(`INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('a', $1)`, [
      '2026-11-12T00:00:00Z',
    ]);
    expect((await nodes(from, to)).warnings).toContain(said);
    expect(await balance('spares')).toEqual([said]);
    const later = await nodes('2026-11-12T00:00:00Z', '2026-11-12T01:00:00Z');
    expect(later.warnings).toEqual([]);
  });

  it('a long gap that began before the new meter took over, or ends after the old one left, is not shown', async () => {
    const october = async (device: string) =>
      (await one(device, '2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z', 'day')).unallocatedKwh;
    const at = '2026-10-25T00:00:00Z';
    await links([['x', 'u', at, at]]);
    expect(await october('u')).toBeUndefined();
    await links([['u', 'v', at, at]]);
    expect(await october('v')).toBeUndefined();
    expect(await october('u')).toBeUndefined();
  });

  it('an undone link changes nothing', async () => {
    const [from, to] = hourAt10();
    await tree('b');
    await links([]);
    const before = [await nodes(from, to), await one('b', from, to)];
    await links([['a', 'b', t('10:30'), t('10:50')]], false);
    await db.query('UPDATE app.meter_replacement SET undone_at = now()');
    expect([await nodes(from, to), await one('b', from, to)]).toEqual(before);
  });

  it('a long gap of an old meter is still named beside the place', async () => {
    await links([['u', 'v', '2026-10-30T00:00:00Z', '2026-10-30T00:00:00Z']]);
    const month = await one('v', '2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z', 'day');
    expect(month.unallocatedKwh).toBe(500);
    // once, also when both meters are asked for
    const both = await get(
      `/energy/nodes?grain=day&${range('2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z')}&deviceId=u,v`,
    );
    expect(
      both.devices.reduce((a: number, d: { unallocated?: number }) => a + (d.unallocated ?? 0), 0),
    ).toBe(500);
  });

  it('random changes and periods: each bucket is the sum of each meter for its own time', async () => {
    await tree('c');
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const overlap = (a: number, b: number, c: number, d: number) =>
      Math.max(0, (Math.min(b, d) - Math.max(a, c)) / MIN);
    /** An instant inside the data: often on an hour or on site midnight. */
    const instant = () => {
      const at = DATA_FROM + 2 * HOUR + rnd((DATA_TO - DATA_FROM) / MIN - 240) * MIN;
      const kind = rnd(4);
      if (kind === 0) return Math.floor(at / HOUR) * HOUR;
      if (kind === 1) return Math.floor((at + 5 * HOUR) / DAY) * DAY - 5 * HOUR;
      return at;
    };
    for (let trial = 0; trial < 60; trial++) {
      const q = [instant(), instant(), instant(), instant()].sort((x, y) => x - y) as [
        number,
        number,
        number,
        number,
      ];
      const [e1, e2] = [q[0], q[2]];
      let [s1, s2] = [q[1], q[3]];
      // one change in three has no gap
      if (rnd(3) === 0) s1 = e1;
      if (rnd(3) === 0) s2 = e2;
      if (e2 <= s1) continue;
      await links([
        ['a', 'b', iso(e1), iso(s1)],
        ['b', 'c', iso(e2), iso(s2)],
      ]);
      const parts: Record<string, [number, number]> = {
        a: [DATA_FROM, e1],
        b: [s1, e2],
        c: [s2, DATA_TO],
      };
      const from = Math.floor(instant() / HOUR) * HOUR;
      const to = Math.min(DATA_TO, from + (1 + rnd(50)) * HOUR);
      for (const grain of ['hour', 'day', 'month'] as const) {
        for (const [asked, meters] of [
          ['c', ['a', 'b', 'c']],
          ['b', ['b']],
          ['a', ['a']],
        ] as const) {
          const got = await one(asked, iso(from), iso(to), grain);
          const unit = asked === 'b' ? 1 : 1000;
          // the data is all in November, a month of 30 days
          const size = grain === 'hour' ? HOUR : grain === 'day' ? DAY : 30 * DAY;
          const shift = grain === 'hour' ? 0 : 5 * HOUR;
          const first =
            grain === 'month'
              ? Date.parse('2026-10-31T19:00:00Z')
              : Math.floor((from + shift) / size) * size - shift;
          const want: unknown[] = [];
          for (let at = first; at < to; at += size) {
            const lo = Math.max(at, from);
            const hi = Math.min(at + size, to);
            let kwh = 0;
            let minutes = 0;
            for (const m of meters) {
              const n = overlap(lo, hi, ...parts[m]!);
              kwh += n * RATE[m]!;
              minutes += n;
            }
            if (minutes === 0) continue;
            // the place expects the whole bucket; an old meter alone only its own time in it
            const expected =
              asked === 'c'
                ? (hi - lo) / MIN
                : overlap(lo, hi, asked === 'a' ? from : parts[asked]![0], parts[asked]![1]);
            want.push([iso(at), kwh * unit, minutes, expected, minutes === expected]);
          }
          const have = got.series.map(
            (p: {
              ts: string;
              energy: string;
              minutes: number;
              expectedMinutes: number;
              complete: boolean;
            }) => [p.ts, Number(p.energy), p.minutes, p.expectedMinutes, p.complete],
          );
          expect([
            trial,
            grain,
            asked,
            iso(e1),
            iso(s1),
            iso(e2),
            iso(s2),
            iso(from),
            iso(to),
            ...have,
          ]).toEqual([
            trial,
            grain,
            asked,
            iso(e1),
            iso(s1),
            iso(e2),
            iso(s2),
            iso(from),
            iso(to),
            ...want,
          ]);
        }
      }
    }
  }, 120_000);
});
