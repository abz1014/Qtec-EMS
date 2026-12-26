import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import type { ReportModel } from '@qtech-ems/contracts';
import { createApp } from '../src/app.factory';
import { renderCsv } from '../src/reports/render/csv';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

/** A time on a day of November 2026, Pakistan time. */
const at = (hhmm: string, day = 10) => `2026-11-${String(day).padStart(2, '0')}T${hhmm}:00+05:00`;

/**
 * F-11, owner answer 81: the Alarm Summary counts what a retired meter raised before its retirement date. The report
 * is of 10 November.
 *
 * Area "a": rin (retired 10 Nov 12:00), rbef (9 Nov 12:00), raft (11 Nov 12:00), rno (switched off, no date).
 * Area "b": new (took over from old at 12:00 / 12:30) and live. Old is in no node, as after a saved change of meter.
 * loose (retired 10 Nov 12:00) is in no node and no change of meter names it.
 */
describe('Alarm Summary and retired meters (e2e)', () => {
  let fixture: Fixture;
  let db: Client;
  let app: NestFastifyApplication;

  /** Alarm name -> meter, start and whether it is still open. */
  const ALARMS: Record<string, [device: string, start: string, open?: boolean]> = {
    rin09: ['rin', at('09:00')],
    rinOpen: ['rin', at('10:00'), true],
    rin12: ['rin', at('12:00')], // on the date itself
    rin15: ['rin', at('15:00')],
    rbefOld: ['rbef', at('09:00', 9)], // before the date and before the period
    rbef09: ['rbef', at('09:00')],
    raft09: ['raft', at('09:00')],
    rno09: ['rno', at('09:00')],
    old09: ['old', at('09:00')],
    old15: ['old', at('15:00')],
    new09: ['new', at('09:00')], // before it took over
    new15: ['new', at('15:00')],
    live09: ['live', at('09:00')],
    loose09: ['loose', at('09:00')],
  };
  const DEVICES = ['rin', 'rbef', 'raft', 'rno', 'old', 'new', 'live', 'loose'];
  const ids = new Map<string, string>();

  beforeAll(async () => {
    fixture = await createFixture(adminDsn as string);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    for (const [i, id] of DEVICES.entries())
      await db.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ($1, 's1', $1, 'generic', $2, 'tcp1', true)`,
        [id, 80 + i],
      );
    for (const [name, [device, start, open]] of Object.entries(ALARMS)) {
      const r = await db.query(
        `INSERT INTO app.alarm (id, site_id, kind, level, device_id, priority, state, started_at, cleared_at,
                                acknowledged_at, last_pickup_at, direction, category)
         VALUES (gen_random_uuid(), 's1', 'threshold', 'hi', $1, 'high', $2, $3, $4, $4, $3, 'high',
                 'power_quality') RETURNING id`,
        [device, open ? 'active' : 'cleared', start, open ? null : start],
      );
      ids.set(r.rows[0].id as string, name);
    }
    const node = (id: string, parent: string | null, kind: string, meter: string | null = null) =>
      db.query(
        `INSERT INTO app.hierarchy_node (site_id, id, parent_id, kind, name, device_id, is_total, path, depth)
         VALUES ('s1', $1, $2, $3, $1, $4, false, $5, $6)`,
        [id, parent, kind, meter, `/s1/${parent ?? ''}/${id}/`, parent ? 2 : 0],
      );
    await db.query(`DELETE FROM app.hierarchy_node WHERE site_id = 's1'`);
    await node('root', null, 'site');
    await node('a', 'root', 'area');
    await node('b', 'root', 'area');
    for (const id of ['rin', 'rbef', 'raft', 'rno']) await node(`n-${id}`, 'a', 'meter', id);
    await node('n-new', 'b', 'meter', 'new');
    await node('n-live', 'b', 'meter', 'live');
    await db.query(
      `UPDATE device SET enabled = false WHERE id IN ('rin','rbef','raft','rno','old','loose')`,
    );
    // the fixture's own switched-off meter has no alarm
    for (const [id, when] of [
      ['rin', at('12:00')],
      ['rbef', at('12:00', 9)],
      ['raft', at('12:00', 11)],
      ['old', at('12:00')],
      ['loose', at('12:00')],
    ])
      await db.query('INSERT INTO app.device_retirement (device_id, retired_at) VALUES ($1, $2)', [
        id,
        when,
      ]);
    await db.query(
      `INSERT INTO app.meter_replacement
         (id, site_id, node_id, old_device_id, new_device_id, old_end_at, new_start_at)
       VALUES (gen_random_uuid(), 's1', 'n-new', 'old', 'new', $1, $2)`,
      [at('12:00'), at('12:30')],
    );
    app = await createApp(
      {
        databaseUrl: fixture.dsn,
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'off',
        alarmEvalMs: 0,
      },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    await db?.end();
    await fixture?.drop();
  });

  const nameOf = (meter: string, time: string) =>
    Object.entries(ALARMS).find(
      ([, [device, start]]) => device === meter && start === at(time.slice(-5)),
    )![0];

  const params = (picked: string[]) => ({
    template: 'alarm_summary',
    siteId: 's1',
    period: 'custom',
    from: at('00:00'),
    to: at('00:00', 11),
    rollup: 'day',
    sources: picked.map((p) => ({ kind: DEVICES.includes(p) ? 'device' : 'node', id: p })),
  });

  /** The alarms in the report's table and its notes; the four counts and the chart are checked against the table. */
  const report = async (...picked: string[]) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/reports/preview',
      payload: params(picked),
    });
    expect([200, 201]).toContain(res.statusCode);
    const body = JSON.parse(res.body) as Body;
    const model = body.model ?? body;
    const rows = model.table.rows as string[][];
    const alarms = rows.map((r) => nameOf(r[1]!, r[0]!)).sort();
    expect((model.kpis as Body[]).slice(0, 4).map((k) => Number(k.value))).toEqual([
      rows.length,
      rows.length,
      rows.filter((r) => r[5]!.startsWith('Active')).length,
      rows.filter((r) => !r[5]!.includes('acked')).length,
    ]);
    const chart = (model.chart.series as Body[]).flatMap((s) => s.data as number[]);
    expect(chart.reduce((a, b) => a + b, 0)).toBe(rows.length);
    return { alarms, notes: model.notes as string[] };
  };

  const leftOut = (n: number) =>
    n === 1
      ? '1 retired meter in the selection was left out.'
      : `${n} retired meters in the selection were left out.`;
  /** Area b: what the place of `new` holds (old until 12:00, new from 12:30) and the meter beside it. */
  const PLACE_B = ['live09', 'new15', 'old09'];

  it('the site counts a retired meter up to its date: not on it, not after it, not without one', async () => {
    const site = await report();
    // rin inside the period, raft after it, old replaced; rbef was retired before the period
    expect(site.alarms).toEqual([...PLACE_B, 'new09', 'raft09', 'rin09', 'rinOpen'].sort());
    expect(site.notes).toEqual([]);
  });

  it('an area counts them the same way and says only how many it left out', async () => {
    const a = await report('a');
    expect(a.alarms).toEqual(['raft09', 'rin09', 'rinOpen']);
    expect(a.notes).toEqual([leftOut(2)]); // rbef and rno
    const b = await report('b');
    expect(b.alarms).toEqual(PLACE_B);
    expect(b.notes).toEqual([]);
  });

  it('several meters chosen count the same way', async () => {
    const some = await report('rin', 'rbef', 'raft', 'rno', 'live');
    expect(some.alarms).toEqual(['live09', 'raft09', 'rin09', 'rinOpen']);
    expect(some.notes).toEqual([leftOut(2)]);
    expect((await report('rin', 'live')).notes).toEqual([]);
  });

  it('a retired meter outside the tree stays out of the site and of a choice of several', async () => {
    expect((await report()).alarms).not.toContain('loose09');
    const some = await report('loose', 'live');
    expect(some.alarms).toEqual(['live09']);
    expect(some.notes).toEqual([leftOut(1)]);
  });

  it('a retired meter asked for alone shows its own alarms, after its date too, as before', async () => {
    const own: Array<[string, string[]]> = [
      ['rin', ['rin09', 'rin12', 'rin15', 'rinOpen']],
      ['n-rin', ['rin09', 'rin12', 'rin15', 'rinOpen']],
      ['rbef', ['rbef09']],
      ['raft', ['raft09']],
      ['rno', ['rno09']],
      ['old', ['old09', 'old15']],
      ['loose', ['loose09']],
    ];
    for (const [picked, alarms] of own) {
      const meter = picked.replace('n-', '');
      expect([picked, await report(picked)]).toEqual([
        picked,
        { alarms, notes: [`${meter} is retired; showing its own data.`] },
      ]);
    }
  });

  it('a meter that took over and was retired later brings its place up to its date', async () => {
    const retire = async (hhmm: string) => {
      await db.query(`UPDATE device SET enabled = false WHERE id = 'new'`);
      await db.query(
        `INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('new', $1)
         ON CONFLICT (device_id) DO UPDATE SET retired_at = EXCLUDED.retired_at`,
        [at(hhmm)],
      );
    };
    try {
      await retire('16:00');
      expect((await report('b')).alarms).toEqual(PLACE_B);
      await retire('13:00');
      expect((await report('b')).alarms).toEqual(['live09', 'old09']);
    } finally {
      await db.query(`UPDATE device SET enabled = true WHERE id = 'new'`);
    }
  });

  it('the CSV file holds the alarms of the preview', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/reports/preview',
      payload: params(['a']),
    });
    const body = JSON.parse(res.body) as Body;
    const csv = (await renderCsv((body.model ?? body) as ReportModel)).toString('utf8');
    expect(
      [...csv.matchAll(/10 Nov 2026 (\d\d:\d\d),(\w+),/g)].map((m) => `${m[2]} ${m[1]}`).sort(),
    ).toEqual(['raft 09:00', 'rin 09:00', 'rin 10:00']);
  });
});
