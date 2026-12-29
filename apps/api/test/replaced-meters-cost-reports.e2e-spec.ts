import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { ReportPortsService } from '../src/reports/report-ports.service';
import { LINKS_KEPT_MS } from '../src/history/stats.service';
import { Fixture, createFixture } from './db-fixture';
import { setRates, type Send } from './tariff-save';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/**
 * Replaced meters in cost and reports (F-11, R5-4). The links go straight into the database. Every meter sends all the
 * time, before and after its time at the place too, with its own steady load: `a` 60 kW (1 kWh a minute), `b` 120 kW,
 * `c` 180 kW, and `x` (a feeder that is never replaced) 30 kW. `a` and `x` have reactive energy (0.75 kvarh a kWh),
 * `b` and `c` have none. The expected figures are added up here minute by minute, not by the code under test.
 */
describe('replaced meters: cost and reports', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let db: Client;

  const RATE: Record<string, number> = { a: 1, b: 2, c: 3, x: 0.5 };
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DATA_FROM = Date.parse('2026-10-30T00:00:00Z');
  const DATA_TO = Date.parse('2026-11-12T00:00:00Z');
  const TARIFF = {
    schemaVersion: 1,
    currency: 'PKR',
    peakWindows: [{ startHour: 18, endHour: 22 }],
    peakRatePerKwh: 50,
    offPeakRatePerKwh: 20,
    mdiRatePerKw: 1000,
    fixedChargePerMonth: 0,
  };
  /** Midnight in Pakistan at the start of that day. */
  const day = (d: string) => `${d}T00:00:00+05:00`;
  const at = (s: string) => Date.parse(s);
  const iso = (ms: number) => new Date(ms).toISOString();

  /** The chain: a until the midnight that ends October, b until 18:00 on 10 November, c from 18:20. */
  const CHANGE_1 = iso(at(day('2026-11-01')));
  const END_2 = '2026-11-10T13:00:00.000Z';
  const START_3 = '2026-11-10T13:20:00.000Z';
  const CHAIN: Link[] = [
    ['a', 'b', CHANGE_1, CHANGE_1],
    ['b', 'c', END_2, START_3],
  ];
  /** Who was at the place, for the sums of the test. */
  const PLACE: [string, number, number][] = [
    ['a', 0, at(CHANGE_1)],
    ['b', at(CHANGE_1), at(END_2)],
    ['c', at(START_3), Infinity],
  ];

  /** kWh, and how many of them in peak hours, of these meters' own times. */
  const sum = (from: number, to: number, parts: [string, number, number][]) => {
    let kwh = 0;
    let peak = 0;
    for (const [meter, a, b] of parts)
      for (let m = Math.max(a, from); m < Math.min(b, to); m += MIN) {
        kwh += RATE[meter]!;
        const hour = Math.floor((m + 5 * HOUR) / HOUR) % 24;
        if (hour >= 18 && hour < 22) peak += RATE[meter]!;
      }
    return { kwh, peak, money: peak * 50 + (kwh - peak) * 20 };
  };

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    await db.query(
      `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    let unit = 1;
    for (const id of Object.keys(RATE)) {
      await db.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ($1, 's1', $1, 'generic', $2, 'tcp1', true)`,
        [id, unit++],
      );
      await db.query(
        `INSERT INTO tag (device_id, key, unit, is_counter)
         VALUES ($1, 'e_act_del', 'kWh', true), ($1, 'p_total', 'kW', false)`,
        [id],
      );
      if (id === 'a' || id === 'x')
        await db.query(
          `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ($1, 'e_react_del', 'kvarh', true)`,
          [id],
        );
      await db.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT $1::timestamptz + i * INTERVAL '1 minute', t.id,
                i * $3::numeric * CASE t.key WHEN 'e_react_del' THEN 0.75 ELSE 1 END, 0
           FROM tag t CROSS JOIN generate_series(0, $4::int) AS i WHERE t.device_id = $2 AND t.is_counter`,
        [iso(DATA_FROM), id, RATE[id], (DATA_TO - DATA_FROM) / MIN],
      );
    }
    // demand: each meter's own load while at the place, and a far higher one before or after it
    const sample = (id: string, when: string, kw: number) =>
      db.query(
        `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
         SELECT $1::timestamptz, id, $3::float8, $3::float8, $3::float8, 1, 1, 0 FROM tag
          WHERE device_id = $2 AND key = 'p_total'`,
        [when, id, kw],
      );
    await sample('a', '2026-10-31T10:00:00Z', 60);
    await sample('a', '2026-11-05T10:00:00Z', 900); // after it gave way
    await sample('b', '2026-10-31T10:00:00Z', 800); // before it took over
    await sample('b', '2026-11-05T10:00:00Z', 120);
    await sample('c', '2026-11-05T10:01:00Z', 700); // before it took over
    await sample('c', '2026-11-11T10:00:00Z', 180);
    await db.query(`UPDATE ems_gap_spread_setting SET effective_from = '2000-01-01+00'`);
    await db.query(
      `SELECT ems_compute_energy('2026-10-29T00:00:00Z'::timestamptz, '2026-11-13T00:00:00Z'::timestamptz)`,
    );
    for (const cagg of ['energy_1h', 'energy_1d', 'sample_1h'])
      await db.query(`CALL refresh_continuous_aggregate('${cagg}', NULL, NULL)`);

    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    await setRates(send, TARIFF);
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    await db?.end();
    await fixture?.drop();
  });

  const send: Send = async (method, url, body) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      ...(body ? { payload: body as object } : {}),
    });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };

  /** Site, one area; in it the incomer `current` as its total meter and the feeder `x`; `beside` keeps a node too. */
  const tree = async (current: string, beside: string | null = null, total = true) => {
    await db.query(`DELETE FROM app.hierarchy_node WHERE site_id = 's1'`);
    const node = (id: string, parent: string | null, kind: string, meter: string | null = null) =>
      db.query(
        `INSERT INTO app.hierarchy_node (site_id, id, parent_id, kind, name, device_id, is_total, path, depth)
         VALUES ('s1', $1, $2, $3, $1, $4, $5, $6, $7)`,
        [
          id,
          parent,
          kind,
          meter,
          total && id === 'incomer',
          `/s1/${parent ?? ''}/${id}/`,
          parent ? 2 : 0,
        ],
      );
    await node('root', null, 'site');
    await node('main', 'root', 'area');
    await node('incomer', 'main', 'meter', current);
    await node('feeder', 'main', 'meter', 'x');
    if (beside) await node('left', 'main', 'meter', beside);
  };

  type Link = [old: string, next: string, end: string, start: string];
  const links = async (rows: Link[], retire = true) => {
    await db.query('DELETE FROM app.meter_replacement');
    await db.query(`UPDATE device SET enabled = true WHERE site_id = 's1'`);
    await db.query(`DELETE FROM app.device_retirement`);
    for (const [oldId, newId, end, start] of rows) {
      await db.query(
        `INSERT INTO app.meter_replacement (id, site_id, node_id, old_device_id, new_device_id, old_end_at, new_start_at)
         VALUES (gen_random_uuid(), 's1', 'incomer', $1, $2, $3, $4)`,
        [oldId, newId, end, start],
      );
      if (!retire) continue;
      await db.query(`UPDATE device SET enabled = false WHERE id = $1`, [oldId]);
      await db.query(`INSERT INTO app.device_retirement (device_id, retired_at) VALUES ($1, $2)`, [
        oldId,
        end,
      ]);
    }
    // the demand readings keep the links for a moment
    await new Promise((done) => setTimeout(done, LINKS_KEPT_MS + 100));
  };

  const get = async (url: string) => {
    const res = await send('GET', url);
    expect(res.status).toBe(200);
    return res.body;
  };
  const q = (from: string, to: string) =>
    `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  const cost = (from: string, to: string, extra = '') => get(`/cost?${q(from, to)}${extra}`);
  const report = async (
    template: string,
    from: string,
    to: string,
    sources: { kind: string; id: string }[] = [],
  ) => {
    const res = await send('POST', '/reports/preview', {
      template,
      period: 'custom',
      from,
      to,
      rollup: 'day',
      sources,
    });
    expect([200, 201]).toContain(res.status);
    return res.body.model ?? res.body;
  };
  const kpi = (model: { kpis: { label: string; value: string }[] }, label: string) =>
    model.kpis.find((k) => k.label === label)!.value;
  const num = (v: string) => Number(v.replace(/,/g, ''));
  /** kWh of the site on the screens, by day. */
  const screen = async (from: string, to: string) => {
    const r = await get(`/energy/nodes?grain=hour&${q(from, to)}`);
    return r.nodes.find((n: { nodeId: string }) => n.nodeId === 'root').total as number;
  };

  const same = async (from: string, to: string, parts: [string, number, number][]) => {
    const own = sum(at(from), at(to), parts);
    const c = await cost(from, to);
    expect(c.offpeakKwh + c.peakKwh).toBeCloseTo(own.kwh, 3);
    expect(c.peakKwh).toBeCloseTo(own.peak, 3);
    expect(c.totals.offpeak + c.totals.peak).toBeCloseTo(own.money, 2);
    expect(await screen(from, to)).toBeCloseTo(own.kwh, 3);
    const usage = await report('energy_usage', from, to);
    expect(num(kpi(usage, 'Total energy'))).toBe(Math.round(own.kwh));
    expect(num(kpi(usage, 'Energy cost'))).toBeCloseTo(c.totals.total, 0);
    const co2 = await report('co2', from, to);
    expect(num(kpi(co2, 'Energy basis'))).toBe(Math.round(own.kwh));
    return { c, usage, co2, own };
  };

  it('chain of three over a bill midnight, a rate edge and a 20 minute gap: screen, cost and reports agree', async () => {
    await tree('c');
    await links(CHAIN);
    // the day of the second change: b to 18:00 (the start of the peak rate), nothing to 18:20, then c
    const { c, usage } = await same(day('2026-11-10'), day('2026-11-11'), PLACE);
    expect(c.peakKwh).toBe(3 * (4 * 60 - 20));
    expect(c.warnings).toContain('Energy data is incomplete for part of the period');
    expect(usage.notes).toContain(
      'Meter replaced on 10 Nov 18:00: b by c; no data for 20 minutes.',
    );
    // the days around the first change, which is at midnight
    await same(day('2026-10-31'), day('2026-11-01'), PLACE);
    await same(day('2026-11-01'), day('2026-11-02'), PLACE);
    const across = await same(day('2026-10-31'), day('2026-11-03'), PLACE);
    expect(across.usage.notes).toContain('Meter replaced on 01 Nov 00:00: a by b.');
    await same(day('2026-10-31'), day('2026-11-12'), PLACE);
    // the period that starts at the change holds the new meter only, and says nothing about it
    const after = await report('energy_usage', day('2026-11-01'), day('2026-11-02'));
    expect(after.notes.filter((n: string) => n.startsWith('Meter replaced'))).toEqual([]);
  });

  it('a change at 06:00: each side is priced and counted for its own meter', async () => {
    await tree('b');
    const six = iso(at('2026-11-05T06:00:00+05:00'));
    await links([['a', 'b', six, six]]);
    const parts: [string, number, number][] = [
      ['a', 0, at(six)],
      ['b', at(six), Infinity],
    ];
    await same(day('2026-11-05'), day('2026-11-06'), parts);
    await same('2026-11-05T06:00:00+05:00', '2026-11-06T06:00:00+05:00', parts);
  });

  it('golden, priced by hand: 60 kW ends 15:30, 120 kW starts 15:50: 30 + 20 = 50 kWh, PKR 1,000', async () => {
    await tree('b');
    await db.query(`DELETE FROM app.hierarchy_node WHERE site_id = 's1' AND id = 'feeder'`);
    await links([['a', 'b', '2026-11-05T10:30:00.000Z', '2026-11-05T10:50:00.000Z']]);
    // 15:00 to 16:00 in Pakistan, off-peak at PKR 20: 30 minutes of 1 kWh, 20 of nothing, 10 of 2 kWh
    const c = await cost('2026-11-05T15:00:00+05:00', '2026-11-05T16:00:00+05:00');
    expect([c.offpeakKwh, c.peakKwh]).toEqual([50, 0]);
    expect(c.totals.offpeak).toBe(1000);
  });

  it('maximum demand: the highest of the place, never the sum, in cost and in the report', async () => {
    await tree('c');
    await links(CHAIN);
    const c = await cost(day('2026-11-01'), day('2026-11-12'));
    const alone = c.totals.mdi;
    await links([]);
    await tree('c');
    // the same month with `c` alone, whose own highest is 700 kW
    const plain = await cost(day('2026-11-01'), day('2026-11-12'));
    expect(alone / plain.totals.mdi).toBeCloseTo(180 / 700, 6);
    await links(CHAIN);
    const r = await report('demand_mdi', day('2026-10-31'), day('2026-11-12'));
    expect(kpi(r, 'Peak demand')).toBe('180.0');
    expect(r.notes).toContain(
      'Meter replaced on 01 Nov 00:00: a by b; on 10 Nov 18:00: b by c; no data for 20 minutes.',
    );
  });

  it('old meters still switched on, or with their own node, are not counted twice', async () => {
    const [from, to] = [day('2026-10-31'), day('2026-11-12')];
    await tree('c');
    await links(CHAIN, false);
    await same(from, to, PLACE);
    for (const retire of [true, false]) {
      await tree('c', 'b');
      await links(CHAIN, retire);
      await same(from, to, PLACE);
    }
  });

  it('an old meter used again elsewhere: cost and reports count it to its end, as energy, and say so', async () => {
    await tree('c', 'a');
    await links(CHAIN, false);
    const [from, to] = [day('2026-10-31'), day('2026-11-12')];
    const line =
      '"a" was replaced on 1 Nov 00:00; what it measured after that is not counted at "left".';
    const c = await cost(from, to, '&nodeIds=left');
    expect(c.offpeakKwh + c.peakKwh).toBe(1440);
    expect(c.warnings).toContain(line);
    for (const template of ['energy_usage', 'demand_mdi', 'power_factor', 'co2']) {
      const notes: string[] = (await report(template, from, to)).notes;
      expect([template, notes.filter((n) => n === line)]).toEqual([template, [line]]);
    }
  });

  it('an old meter asked for alone is only itself, up to its end', async () => {
    await tree('c');
    await links(CHAIN);
    // a was at the place for 31 October only (1,440 kWh), though it sends to this day
    const r = await report('co2', day('2026-10-31'), day('2026-11-12'), [
      { kind: 'device', id: 'a' },
    ]);
    expect(r.notes).toContain('Meter replaced on 01 Nov 00:00: a by b.');
    expect(num(kpi(r, 'Energy basis'))).toBe(1440);
    // retired at the change and without a node, as a saved replacement leaves it
    const alone = [{ kind: 'device', id: 'a' }];
    const kept = await report('energy_usage', day('2026-10-31'), day('2026-11-12'), alone);
    expect(num(kpi(kept, 'Total energy'))).toBe(1440);
    const factor = await report('power_factor', day('2026-10-31'), day('2026-11-12'), alone);
    expect(kpi(factor, 'Average power factor')).toBe('0.800');
    // the same for an old meter still switched on: the reports need its own figures beside the place's
    await links(CHAIN, false);
    const source = [{ kind: 'device', id: 'a' }];
    const usage = await report('energy_usage', day('2026-10-31'), day('2026-11-12'), source);
    expect(num(kpi(usage, 'Total energy'))).toBe(1440);
    const pf = await report('power_factor', day('2026-10-31'), day('2026-11-12'), source);
    expect(kpi(pf, 'Average power factor')).toBe('0.800');
  });

  it('power factor: none while a meter without reactive energy was at the place, and it says so', async () => {
    await tree('b');
    await db.query(`DELETE FROM app.hierarchy_node WHERE site_id = 's1' AND id = 'feeder'`);
    const change = iso(at('2026-11-05T12:00:00+05:00'));
    await links([['a', 'b', change, change]]);
    const r = await report('power_factor', day('2026-11-04'), day('2026-11-07'));
    // 4 November is `a` alone: 0.8. On the 5th and 6th `b` was there, which measures no reactive energy
    // (periods at the end with no power factor are not listed, as for any meter without reactive energy)
    expect(r.table.rows.map((row: unknown[]) => row[3])).toEqual([0.8]);
    expect(kpi(r, 'Average power factor')).toBe('0.800');
    expect(r.notes).toContain(
      'b: b has no reactive energy counter, so no power factor is worked out for the periods it was there.',
    );
  });

  it('a tree without a total meter: an old meter beside its place is not added a second time', async () => {
    const [from, to] = [day('2026-10-31'), day('2026-11-12')];
    const x: [string, number, number] = ['x', 0, Infinity];
    for (const retire of [true, false]) {
      await tree('c', 'b', false);
      await links(CHAIN, retire);
      await same(from, to, [...PLACE, x]);
    }
  });

  it('the old meter\'s node after its end: no "comm lost" and no "no energy data"', async () => {
    await tree('c', 'a');
    await links(CHAIN, false);
    const c = await cost(day('2026-11-05'), day('2026-11-06'), '&nodeIds=left');
    expect(c.offpeakKwh ?? 0).toBe(0);
    expect(c.warnings.filter((w: string) => /comm lost|no energy data|partial/i.test(w))).toEqual(
      [],
    );
  });

  it('after an undone link a report says nothing about a replaced meter', async () => {
    await tree('c');
    await links(CHAIN);
    for (const newId of ['c', 'b'])
      await db.query(
        'UPDATE app.meter_replacement SET undone_at = now() WHERE new_device_id = $1',
        [newId],
      );
    for (const template of ['energy_usage', 'demand_mdi', 'power_factor', 'co2']) {
      const r = await report(template, day('2026-10-31'), day('2026-11-12'));
      expect([template, r.notes.filter((n: string) => n.startsWith('Meter replaced'))]).toEqual([
        template,
        [],
      ]);
    }
  });

  it('a place and its old meter picked together: the old one is named as part of the place', async () => {
    const said = 'a is counted as part of its place.';
    await tree('c');
    await links(CHAIN);
    const both = [
      { kind: 'device', id: 'c' },
      { kind: 'device', id: 'a' },
    ];
    for (const template of ['energy_usage', 'demand_mdi', 'power_factor', 'co2']) {
      const notes: string[] = (
        await report(template, day('2026-10-31'), day('2026-11-12'), both)
      ).notes.filter((n: string) => /part of its place|etired meter/.test(n));
      expect([template, notes]).toEqual([template, [said]]);
    }
    // in a period in which the old meter was not at the place, it is in no figure: said as before
    const later: string[] = (await report('co2', day('2026-11-02'), day('2026-11-05'), both)).notes;
    expect(later).toContain('1 retired meter is not counted.');
    expect(later).not.toContain(said);
  });

  it('an old meter without a node picked alone: the cost dash says why, and a later period too', async () => {
    await tree('c');
    await links(CHAIN);
    const alone = [{ kind: 'device', id: 'a' }];
    const usage = await report('energy_usage', day('2026-10-31'), day('2026-11-12'), alone);
    expect(usage.kpis.find((k: { label: string }) => k.label === 'Energy cost')).toMatchObject({
      value: '—',
      note: 'no cost: this meter is not in the plant tree any more',
    });
    const later: string[] = (await report('co2', day('2026-11-05'), day('2026-11-08'), alone))
      .notes;
    expect(later).toContain('a: not at the place in this period.');
    expect(later.filter((n) => /comm lost|partial/.test(n))).toEqual([]);
  });

  it('the screens are told when the meter of a place had no reactive energy counter', async () => {
    await tree('b');
    const change = iso(at('2026-11-05T12:00:00+05:00'));
    const [from, to] = [day('2026-11-04'), day('2026-11-07')];
    const read = async (tag: string) =>
      (await get(`/energy/nodes?grain=day&tagKey=${tag}&deviceId=b&${q(from, to)}`)).devices[0];
    await links([['a', 'b', change, change]]);
    expect((await read('e_react_del')).noCounter).toEqual([
      { from: change, to: iso(at(to)), deviceId: 'b' },
    ]);
    expect(await read('e_act_del')).not.toHaveProperty('noCounter');
    // without a change of meter the answer has no such field
    await links([]);
    expect(await read('e_act_del')).not.toHaveProperty('noCounter');
  });

  it('a kvarh counter in a unit that cannot be added is no counter for the screens either', async () => {
    await tree('b');
    const change = iso(at('2026-11-05T12:00:00+05:00'));
    const [from, to] = [day('2026-11-04'), day('2026-11-07')];
    await links([['a', 'b', change, change]]);
    // the new meter has a counter of its own here, so the old one's unit is the odd one
    await db.query(
      `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ('b', 'e_react_del', 'kvarh', true)`,
    );
    await db.query(`UPDATE tag SET unit = 'kWh' WHERE device_id = 'a' AND key = 'e_react_del'`);
    try {
      const read = await get(
        `/energy/nodes?grain=day&tagKey=e_react_del&deviceId=b&${q(from, to)}`,
      );
      expect(read.devices[0].noCounter).toEqual([
        { from: iso(at(from)), to: change, deviceId: 'a' },
      ]);
    } finally {
      await db.query(`UPDATE tag SET unit = 'kvarh' WHERE device_id = 'a' AND key = 'e_react_del'`);
      await db.query(`DELETE FROM tag WHERE device_id = 'b' AND key = 'e_react_del'`);
    }
  });

  it('an old kvarh counter in an energy unit of another kind: the report gives that time no power factor', async () => {
    // x has a kvarh counter and readings of its own: it takes over here, and leaves its feeder node
    await tree('b');
    await db.query(`DELETE FROM app.hierarchy_node WHERE site_id = 's1' AND id = 'feeder'`);
    await db.query(
      `UPDATE app.hierarchy_node SET device_id = 'x' WHERE site_id = 's1' AND id = 'incomer'`,
    );
    const change = iso(at('2026-11-05T12:00:00+05:00'));
    await links([['a', 'x', change, change]]);
    await db.query(`UPDATE tag SET unit = 'kWh' WHERE device_id = 'a' AND key = 'e_react_del'`);
    try {
      const r = await report('power_factor', day('2026-11-04'), day('2026-11-07'));
      expect(r.notes).toContain(
        'x: a has no reactive energy counter, so no power factor is worked out for the periods it was there.',
      );
      // only the day after the change is left: kvarh is 0.75 of the kWh there
      expect(kpi(r, 'Average power factor')).toBe('0.800');
    } finally {
      await db.query(`UPDATE tag SET unit = 'kvarh' WHERE device_id = 'a' AND key = 'e_react_del'`);
    }
  });

  it('the newest meter with a unit of another kind: every meter keeps counting, as before', async () => {
    await tree('b');
    const change = iso(at('2026-11-05T12:00:00+05:00'));
    const [from, to] = [day('2026-11-04'), day('2026-11-07')];
    await links([['a', 'b', change, change]]);
    await db.query(
      `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ('b', 'e_react_del', 'kWh', true)`,
    );
    try {
      const read = await get(
        `/energy/nodes?grain=day&tagKey=e_react_del&deviceId=b&${q(from, to)}`,
      );
      expect(read.devices[0]).not.toHaveProperty('noCounter');
    } finally {
      await db.query(`DELETE FROM tag WHERE device_id = 'b' AND key = 'e_react_del'`);
    }
  });

  it('a place changed twice, the middle meter picked alone: before it came it is not there, and its own time is whole', async () => {
    await tree('c');
    await links([
      ['a', 'b', iso(at('2026-11-05T06:00:00+05:00')), iso(at('2026-11-05T06:00:00+05:00'))],
      ['b', 'c', iso(at('2026-11-12T18:00:00+05:00')), iso(at('2026-11-12T18:00:00+05:00'))],
    ]);
    const alone = [{ kind: 'device', id: 'b' }];
    const flags = (notes: string[]) => notes.filter((n) => /comm lost|partial|not at/.test(n));
    // 1 to 4 November: it was not there yet
    const before = await report('co2', day('2026-11-01'), day('2026-11-05'), alone);
    expect(flags(before.notes)).toEqual(['b: not at the place in this period.']);
    // 4 to 6 November: it came at 06:00 on the 5th, and all of that time has data
    const own = await report('co2', day('2026-11-04'), day('2026-11-07'), alone);
    expect(num(kpi(own, 'Energy basis'))).toBe(42 * 60 * RATE['b']!);
    expect(flags(own.notes)).toEqual([]);
    const month = await get(
      `/energy/nodes?grain=month&deviceId=b&${q(day('2026-11-01'), day('2026-11-08'))}`,
    );
    expect([month.devices[0].total, month.devices[0].coverage]).toEqual([66 * 60 * RATE['b']!, 1]);
  });

  it('a warning of a place that comes with every read of it is said once', async () => {
    await tree('c');
    await links(CHAIN);
    await db.query(`UPDATE tag SET unit = 'kvarh' WHERE device_id = 'a' AND key = 'e_act_del'`);
    try {
      // the cost reads 62 days at a time: the old meter was at the place in both parts
      const c = await cost(day('2026-08-01'), day('2026-11-12'));
      expect(c.warnings.filter((w: string) => w.includes('cannot be added'))).toHaveLength(1);
    } finally {
      await db.query(`UPDATE tag SET unit = 'kWh' WHERE device_id = 'a' AND key = 'e_act_del'`);
    }
  });

  it('a meter used again elsewhere is named only when its node is chosen', async () => {
    await tree('c', 'a');
    await links(CHAIN, false);
    const line =
      '"a" was replaced on 1 Nov 00:00; what it measured after that is not counted at "left".';
    const [from, to] = [day('2026-10-31'), day('2026-11-03')];
    const said = (lines: string[]) => lines.filter((w) => w === line).length;
    for (const [node, times] of [
      ['feeder', 0],
      ['left', 1],
      ['main', 1],
    ] as const) {
      const c = await cost(from, to, `&nodeIds=${node}`);
      const r = await report('co2', from, to, [{ kind: 'node', id: node }]);
      expect([node, said(c.warnings), said(r.notes)]).toEqual([node, times, times]);
    }
    const x = await report('co2', from, to, [{ kind: 'device', id: 'x' }]);
    expect(said(x.notes)).toBe(0);
  });

  it('a report sees only the links and old meters of its own site', async () => {
    await tree('c');
    await links(CHAIN);
    await db.query(`INSERT INTO site (id, name) VALUES ('s2', 'Other site')`);
    try {
      await db.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled) VALUES
           ('p', 's2', 'p', 'generic', 40, 'tcp1', false), ('r', 's2', 'r', 'generic', 41, 'tcp1', true)`,
      );
      await db.query(
        `INSERT INTO tag (device_id, key, unit, is_counter)
         VALUES ('p', 'e_act_del', 'kWh', true), ('r', 'e_act_del', 'kWh', true)`,
      );
      await db.query(
        `INSERT INTO app.meter_replacement (id, site_id, node_id, old_device_id, new_device_id, old_end_at, new_start_at)
         VALUES (gen_random_uuid(), 's2', 'there', 'p', 'r', $1, $1)`,
        [CHANGE_1],
      );
      const ports = app.get(ReportPortsService);
      const signal = new AbortController().signal;
      expect((await ports.places('s1', signal)).map((l) => l.oldDeviceId).sort()).toEqual([
        'a',
        'b',
      ]);
      const energy = await ports.nodeEnergy(
        {
          siteId: 's1',
          tagKey: 'e_act_del',
          from: new Date(day('2026-10-31')),
          to: new Date(day('2026-11-03')),
          grain: 'day',
        },
        signal,
      );
      const ids = energy.devices.map((d) => d.deviceId);
      expect(['a', 'b', 'p'].filter((id) => ids.includes(id))).toEqual(['a', 'b']);
    } finally {
      await db.query(`DELETE FROM app.meter_replacement WHERE site_id = 's2'`);
      await db.query(`DELETE FROM tag WHERE device_id IN ('p', 'r')`);
      await db.query(`DELETE FROM device WHERE site_id = 's2'`);
      await db.query(`DELETE FROM site WHERE id = 's2'`);
    }
  });

  describe('a new meter with no data before it takes over', () => {
    const CHANGE = iso(at('2026-11-05T11:20:00+05:00'));

    beforeAll(async () => {
      await db.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ('n', 's1', 'n', 'generic', 9, 'tcp1', true)`,
      );
      await db.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ('n', 'e_act_del', 'kWh', true)`,
      );
      // its first reading is at the change
      await db.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT $1::timestamptz + i * INTERVAL '1 minute', t.id, i * 2, 0
           FROM tag t CROSS JOIN generate_series(0, $2::int) AS i WHERE t.device_id = 'n'`,
        [CHANGE, (DATA_TO - at(CHANGE)) / MIN],
      );
      await db.query(
        `SELECT ems_compute_energy('2026-11-04T00:00:00Z'::timestamptz, '2026-11-13T00:00:00Z'::timestamptz)`,
      );
      for (const cagg of ['energy_1h', 'energy_1d'])
        await db.query(`CALL refresh_continuous_aggregate('${cagg}', NULL, NULL)`);
    });

    const place = async () => {
      await tree('n');
      await db.query(`DELETE FROM app.hierarchy_node WHERE site_id = 's1' AND id = 'feeder'`);
      await links([['a', 'n', CHANGE, CHANGE]]);
    };

    it('the average per production day counts the days of the old meter too', async () => {
      await place();
      const from = '2026-10-31T06:00:00+05:00';
      const to = '2026-11-08T06:00:00+05:00';
      const r = await report('energy_usage', from, to);
      const total = num(kpi(r, 'Total energy'));
      expect(total).toBe(15520);
      expect(num(kpi(r, 'Average per production day'))).toBe(Math.round(total / 8));
    });

    it('a first reading at the change leaves no partial note', async () => {
      await place();
      const c = await cost(day('2026-11-05'), day('2026-11-06'));
      expect(c.warnings.filter((w: string) => w.startsWith('The total is partial'))).toEqual([]);
    });

    it('the tariff preview prices a month before the change from the old meter', async () => {
      await place();
      // no other meter that has data for October
      await db.query(`UPDATE device SET enabled = false WHERE id IN ('b', 'c', 'x')`);
      const res = await send('POST', '/cost/tariff/versions/preview', {
        action: 'create',
        effectiveFrom: '2026-10-01',
        tariff: { ...TARIFF, offPeakRatePerKwh: 30 },
      });
      expect(res.status).toBe(200);
      const october = res.body.months.find((m: { month: string }) => m.month === '2026-10');
      expect(october).toMatchObject({ incomplete: false });
      expect(october.old.energy).toBeGreaterThan(0);
    });
  });
});
