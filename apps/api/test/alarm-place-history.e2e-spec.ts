import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { ScopeResolver } from '../src/alarms/scope-resolver';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

/** A time on 10 November 2026, Pakistan time. */
const at = (hhmm: string) => `2026-11-10T${hhmm}:00+05:00`;

/**
 * F-11 (A3): the alarms of a place hold those of the meters that stood there before, each for its own time.
 * No save API is on this branch, so links and tree are written into the tables.
 *
 * The tree: area "main" with the incomer node "n1" (meter b, which took over from a: a ended 10:30, b started 10:50,
 * and a took over from z at 06:00) and the node "n2" (meter x).
 */
describe('alarm history of a place with replaced meters (e2e)', () => {
  let fixture: Fixture;
  let db: Client;
  let app: NestFastifyApplication;

  /** Alarm name -> meter and start. */
  const ALARMS: Record<string, [device: string, time: string]> = {
    z1: ['z', '05:00'],
    zLate: ['z', '07:00'], // after z ended
    aEarly: ['a', '05:30'], // before a took over
    a1: ['a', '09:00'],
    aLate: ['a', '10:35'], // after a ended
    b0: ['b', '10:40'], // before b took over
    b1: ['b', '11:00'],
    x1: ['x', '09:30'],
  };
  const ids = new Map<string, string>();
  const nameOf = (id: string) => [...ids].find(([, v]) => v === id)?.[0] ?? id;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn as string);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    for (const [i, id] of ['z', 'a', 'b', 'x'].entries())
      await db.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ($1, 's1', $2, 'generic', $3, 'tcp1', true)`,
        [id, `Meter ${id.toUpperCase()}`, 80 + i],
      );
    for (const [name, [device, time]] of Object.entries(ALARMS)) await insert(name, device, time);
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

  /** One alarm, by default ended and acknowledged when it started. */
  async function insert(
    name: string,
    device: string,
    time: string,
    { active = false, acked = true, pickup = time } = {},
  ) {
    const r = await db.query(
      `INSERT INTO app.alarm (id, site_id, kind, level, device_id, priority, state, started_at, cleared_at,
                              acknowledged_at, last_pickup_at, direction, category)
       VALUES (gen_random_uuid(), 's1', 'threshold', 'hi', $1, 'high', $2, $3, $4, $5, $6, 'high',
               'power_quality') RETURNING id`,
      [
        device,
        active ? 'active' : 'cleared',
        at(time),
        active ? null : at(time),
        acked ? at(time) : null,
        at(pickup),
      ],
    );
    ids.set(name, r.rows[0].id as string);
  }

  /** Alarms of one test only. */
  const extras: string[] = [];
  const extra = async (
    name: string,
    device: string,
    time: string,
    over?: Parameters<typeof insert>[3],
  ) => {
    await insert(name, device, time, over);
    ALARMS[name] = [device, time];
    extras.push(name);
  };
  afterEach(async () => {
    for (const name of extras.splice(0)) {
      await db.query('DELETE FROM app.alarm WHERE id = $1', [ids.get(name)]);
      ids.delete(name);
      delete ALARMS[name];
    }
  });

  afterAll(async () => {
    await app?.close();
    await db?.end();
    await fixture?.drop();
  });

  /** `spare`: meter a is switched on again and stands at its own node "n3". */
  const setUp = async ({ linked = true, spare = false } = {}) => {
    await db.query('DELETE FROM app.meter_replacement');
    await db.query(`DELETE FROM app.hierarchy_node WHERE site_id = 's1'`);
    const node = (id: string, parent: string | null, kind: string, name: string, meter?: string) =>
      db.query(
        `INSERT INTO app.hierarchy_node (site_id, id, parent_id, kind, name, device_id, is_total, path, depth)
         VALUES ('s1', $1, $2, $3, $4, $5, false, $6, $7)`,
        [id, parent, kind, name, meter ?? null, `/s1/${parent ?? ''}/${id}/`, parent ? 2 : 0],
      );
    await db.query(`UPDATE device SET enabled = true WHERE id IN ('z', 'a', 'b', 'x')`);
    await node('root', null, 'site', 'Plant');
    await node('main', 'root', 'area', 'Main');
    await node('n1', 'main', 'meter', 'Incomer', 'b');
    await node('n2', 'main', 'meter', 'Feeder', 'x');
    if (spare) await node('n3', 'root', 'meter', 'Workshop', 'a');
    await db.query(`UPDATE device SET enabled = false WHERE id = 'z' OR (id = 'a' AND NOT $1)`, [
      spare,
    ]);
    if (linked)
      for (const [old, next, end, start] of [
        ['z', 'a', '06:00', '06:00'],
        ['a', 'b', '10:30', '10:50'],
      ])
        await db.query(
          `INSERT INTO app.meter_replacement
             (id, site_id, node_id, old_device_id, new_device_id, old_end_at, new_start_at)
           VALUES (gen_random_uuid(), 's1', 'n1', $1, $2, $3, $4)`,
          [old, next, at(end!), at(start!)],
        );
    app.get(ScopeResolver).invalidate();
  };

  const list = async (query = ''): Promise<Body[]> => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/alarms?siteId=s1&view=all&shelved=include&limit=100${query}`,
    });
    expect([res.statusCode, res.body.slice(0, 0)]).toEqual([200, '']);
    return (JSON.parse(res.body) as Body).items;
  };
  const listed = async (query = '') => (await list(query)).map((a) => nameOf(a.id)).sort();

  /** The notes of the last report asked for. */
  let notes: string[] = [];

  /** The meters and times in the table of the Alarm Summary report of that day. */
  const report = async (sources: Array<{ kind: string; id: string }> = []) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/reports/preview',
      payload: {
        template: 'alarm_summary',
        siteId: 's1',
        period: 'custom',
        from: at('00:00'),
        to: '2026-11-11T00:00:00+05:00',
        rollup: 'day',
        sources,
      },
    });
    expect([200, 201]).toContain(res.statusCode);
    const body = JSON.parse(res.body) as Body;
    const model = body.model ?? body;
    notes = model.notes as string[];
    const rows = (model.table.rows as string[][]).map((r) => `${r[1]} ${r[0]!.slice(-5)}`).sort();
    expect(model.kpis[0].value).toBe(String(rows.length));
    return rows;
  };
  const rowsOf = (...names: string[]) =>
    names.map((n) => `Meter ${ALARMS[n]![0].toUpperCase()} ${ALARMS[n]![1]}`).sort();

  // b0 is what b raised before it took over and is over and acknowledged: not the place's
  const PLACE = ['a1', 'b1', 'z1'];

  it('a place lists the alarms of its earlier meters, each for its own time, and names the meter', async () => {
    await setUp();
    expect(await listed('&nodeId=n1')).toEqual(PLACE);
    expect(await listed('&nodeId=main')).toEqual([...PLACE, 'x1'].sort());
    // the screens send the meter of the place
    expect(await listed('&deviceId=b')).toEqual(PLACE);
    expect(await listed('&deviceId=b,x')).toEqual([...PLACE, 'x1'].sort());
    const a1 = (await list('&nodeId=n1')).find((a) => a.id === ids.get('a1'));
    expect([a1.deviceId, a1.deviceName, a1.nodePath]).toEqual([
      'a',
      'Meter A',
      'Plant / Main / Incomer',
    ]);
    // no filter: every alarm of the site, as before
    expect((await listed()).filter((n) => n in ALARMS)).toEqual(Object.keys(ALARMS).sort());
  });

  it('pages through the history of a place', async () => {
    await setUp();
    // more than a page of the earliest meter
    const extra = await db.query(
      `INSERT INTO app.alarm (id, site_id, kind, level, device_id, priority, state, started_at, cleared_at,
                              last_pickup_at, direction, category)
       SELECT gen_random_uuid(), 's1', 'threshold', 'hi', 'z', 'high', 'cleared', t, t, t, 'high', 'power_quality'
         FROM generate_series($1::timestamptz, $1::timestamptz + interval '11 minutes', interval '1 minute') t
       RETURNING id`,
      [at('04:00')],
    );
    try {
      const seen: string[] = [];
      let cursor = '';
      for (let i = 0; i < 4; i++) {
        const res = await app.inject({
          method: 'GET',
          url: `/api/v1/alarms?siteId=s1&view=all&shelved=include&limit=10&nodeId=n1${cursor}`,
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body) as Body;
        seen.push(...body.items.map((a: Body) => a.id as string));
        if (!body.nextCursor) break;
        cursor = `&cursor=${body.nextCursor}`;
      }
      const expected = [...PLACE.map((n) => ids.get(n)!), ...extra.rows.map((r) => r.id as string)];
      expect(seen.sort()).toEqual(expected.sort());
    } finally {
      await db.query('DELETE FROM app.alarm WHERE id = ANY($1::uuid[])', [
        extra.rows.map((r) => r.id),
      ]);
    }
  });

  it('an old meter asked for alone answers as before', async () => {
    await setUp();
    expect(await listed('&deviceId=a')).toEqual(['a1', 'aEarly', 'aLate']);
  });

  it('without a link, or after an undo, the answers are those of today', async () => {
    const answers = async () => ({
      node: await listed('&nodeId=n1'),
      meter: await listed('&deviceId=b'),
      all: (await listed()).filter((n) => n in ALARMS),
      path: (await list()).find((a) => a.id === ids.get('a1')).nodePath,
      site: await report(),
      place: await report([{ kind: 'node', id: 'n1' }]),
    });
    await setUp({ linked: false });
    const today = await answers();
    expect([today.node, today.meter, today.path]).toEqual([['b0', 'b1'], ['b0', 'b1'], null]);
    expect(today.site).toEqual(rowsOf('b0', 'b1', 'x1'));
    await setUp();
    for (const newId of ['b', 'a'])
      await db.query(
        'UPDATE app.meter_replacement SET undone_at = now() WHERE new_device_id = $1',
        [newId],
      );
    app.get(ScopeResolver).invalidate();
    expect(await answers()).toEqual(today);
  });

  it('a spare used elsewhere keeps the two places apart', async () => {
    await setUp({ spare: true });
    // at its new place: only what it raised after it left the old one
    expect(await listed('&nodeId=n3')).toEqual(['aLate']);
    expect(await listed('&deviceId=a')).toEqual(['aLate']);
    expect(await listed('&nodeId=n1')).toEqual(PLACE);
    expect(await listed('&deviceId=a,b')).toEqual([...PLACE, 'aLate'].sort());
    const items = await list();
    const path = (n: string) => items.find((a) => a.id === ids.get(n)).nodePath;
    expect([path('a1'), path('aLate')]).toEqual(['Plant / Main / Incomer', 'Plant / Workshop']);
    expect(await report([{ kind: 'node', id: 'n3' }])).toEqual(rowsOf('aLate'));
    expect(await report([{ kind: 'device', id: 'a' }])).toEqual(rowsOf('aLate'));
    expect(await report([{ kind: 'node', id: 'n1' }])).toEqual(rowsOf(...PLACE));
    expect(await report()).toEqual(rowsOf('a1', 'aEarly', 'aLate', 'b0', 'b1', 'x1', 'z1'));
  });

  it('the Alarm Summary report counts the earlier meters of a place, each for its own time', async () => {
    await setUp();
    expect(await report()).toEqual(rowsOf(...PLACE, 'b0', 'x1'));
    expect(await report([{ kind: 'node', id: 'n1' }])).toEqual(rowsOf(...PLACE));
    expect(await report([{ kind: 'device', id: 'b' }])).toEqual(rowsOf(...PLACE));
    expect(await report([{ kind: 'node', id: 'main' }])).toEqual(rowsOf(...PLACE, 'x1'));
    expect(await report([{ kind: 'node', id: 'n2' }])).toEqual(rowsOf('x1'));
  });

  it('an alarm on the minute of a change belongs to the meter that starts, list and report', async () => {
    await setUp();
    await extra('zAtEnd', 'z', '06:00');
    await extra('aAtStart', 'a', '06:00');
    await extra('aAtEnd', 'a', '10:30');
    await extra('bAtStart', 'b', '10:50');
    const expected = [...PLACE, 'aAtStart', 'bAtStart'].sort();
    expect(await listed('&nodeId=n1')).toEqual(expected);
    expect(await report([{ kind: 'node', id: 'n1' }])).toEqual(rowsOf(...expected));
    // raised on the minute its meter took over: already the place's, so it is shown there
    const first = (await list('&nodeId=n1')).find((a) => a.id === ids.get('aAtStart'));
    expect(first.nodePath).toBe('Plant / Main / Incomer');
  });

  it('an open alarm of the current meter counts at its place although it started before it took over', async () => {
    await setUp();
    await extra('bActive', 'b', '10:41', { active: true });
    await extra('bUnacked', 'b', '10:42', { acked: false });
    const expected = [...PLACE, 'bActive', 'bUnacked'].sort();
    expect(await listed('&nodeId=n1')).toEqual(expected);
    expect(await listed('&nodeId=main')).toEqual([...expected, 'x1'].sort());
    expect(await listed('&nodeId=root')).toEqual([...expected, 'x1'].sort());
    expect(await listed('&deviceId=b')).toEqual(expected);
    expect(await report([{ kind: 'node', id: 'n1' }])).toEqual(rowsOf(...expected));
    expect(await report([{ kind: 'device', id: 'b' }])).toEqual(rowsOf(...expected));
  });

  it('an open alarm of a spare from its old place does not show at its new one', async () => {
    await setUp({ spare: true });
    await extra('aOpen', 'a', '09:10', { active: true, acked: false });
    expect(await listed('&nodeId=n3')).toEqual(['aLate']);
    expect(await listed('&deviceId=a')).toEqual(['aLate']);
    expect(await report([{ kind: 'node', id: 'n3' }])).toEqual(rowsOf('aLate'));
    expect(await listed('&nodeId=n1')).toEqual([...PLACE, 'aOpen'].sort());
  });

  it('old meters named beside their successor add nothing: the list is the report', async () => {
    await setUp();
    for (const meters of [
      ['a', 'b'],
      ['z', 'a', 'b'],
    ]) {
      expect(await listed(`&deviceId=${meters.join(',')}`)).toEqual(PLACE);
      expect(await report(meters.map((id) => ({ kind: 'device', id })))).toEqual(rowsOf(...PLACE));
      expect(notes).toContain('Meter A is counted as part of its place.');
      expect(notes.join(' ')).not.toContain('left out');
    }
  });

  it('a replaced meter still on the tree but switched off is not in service', async () => {
    await setUp({ spare: true });
    await db.query(`UPDATE device SET enabled = false WHERE id = 'a'`);
    app.get(ScopeResolver).invalidate();
    expect(await listed('&deviceId=a')).toEqual(['a1', 'aEarly', 'aLate']);
    expect(await report([{ kind: 'device', id: 'a' }])).toEqual(rowsOf('a1', 'aEarly', 'aLate'));
  });

  it('a replaced meter switched on again but not on the tree is not in service', async () => {
    await setUp();
    await db.query(`UPDATE device SET enabled = true WHERE id = 'a'`);
    app.get(ScopeResolver).invalidate();
    expect(await listed('&deviceId=a')).toEqual(['a1', 'aEarly', 'aLate']);
    expect(await report([{ kind: 'device', id: 'a' }])).toEqual(rowsOf('a1', 'aEarly', 'aLate'));
    expect(await listed('&deviceId=a,b')).toEqual(PLACE);
    expect(
      await report([
        { kind: 'device', id: 'a' },
        { kind: 'device', id: 'b' },
      ]),
    ).toEqual(rowsOf(...PLACE));
  });

  it('names the location by the start of an alarm, not by its last pick-up', async () => {
    await setUp({ spare: true });
    await extra('aLong', 'a', '10:00', { pickup: '10:40' });
    const item = (await list('&nodeId=n1')).find((a) => a.id === ids.get('aLong'));
    expect(item.nodePath).toBe('Plant / Main / Incomer');
  });
});
