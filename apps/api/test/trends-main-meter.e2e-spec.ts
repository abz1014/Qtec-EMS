/** A site's voltage and power factor where the main meter is not a direct child of the site (plan item F-11). */
import type { TrendSeriesResult } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { createFixture, type Fixture } from './db-fixture';

const FROM = '2026-03-10T00:00:00Z';
const TO = '2026-03-10T01:00:00Z';
const VALUES: Record<string, number> = {
  v_an: 231,
  v_bn: 232,
  v_cn: 230,
  v_ln_avg: 231,
  v_ab: 400,
  v_bc: 401,
  v_ca: 399,
  v_ll_avg: 400,
  pf_total: 0.93,
  freq: 50,
  i_a: 10,
  v_unbalance: 1.5,
};
/** Each meter reads its own offset, so that a test sees which one answered. */
const METERS = { main: 0, second: 1, feeder: 2, sub: 3 } as const;
/** The second meter's current has no unit, so the two currents are never added up. */
const unitOf = (id: string, key: string) =>
  key === 'v_unbalance'
    ? '%'
    : key === 'i_a'
      ? id === 'second'
        ? null
        : 'A'
      : key.startsWith('v')
        ? 'V'
        : key === 'freq'
          ? 'Hz'
          : null;
type Node = [id: string, parent: string | null, kind: string, meter?: string, total?: boolean];

describe('GET /trends below a node without a Total meter of its own', () => {
  let fixture: Fixture;
  let db: Client;
  let app: Awaited<ReturnType<typeof createApp>>;

  beforeAll(async () => {
    fixture = await createFixture(process.env.DATABASE_URL!);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    for (const [id, offset] of Object.entries(METERS)) {
      await db.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ($1, 's1', $1, 'generic', $2, 'tcp1', true)`,
        [id, offset + 1],
      );
      for (const [key, value] of Object.entries(VALUES)) {
        await db.query(
          `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ($1, $2, $3, false)`,
          [id, key, unitOf(id, key)],
        );
        await db.query(
          `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
           SELECT '2026-03-10T00:10:00Z', id, $3::float8, $3::float8, $3::float8, 1, 1, 0 FROM tag
            WHERE device_id = $1 AND key = $2`,
          [id, key, value + offset],
        );
      }
    }
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    await db?.end();
    await fixture?.drop();
  });

  const tree = async (rows: Node[], off: string[] = []) => {
    await db.query(`DELETE FROM app.hierarchy_node WHERE site_id = 's1'`);
    await db.query(`UPDATE device SET enabled = NOT (id = ANY($1)) WHERE site_id = 's1'`, [off]);
    const depth = new Map<string, number>();
    for (const [id, parent, kind, meter = null, total = false] of rows) {
      depth.set(id, parent ? depth.get(parent)! + 1 : 0);
      await db.query(
        `INSERT INTO app.hierarchy_node (site_id, id, parent_id, kind, name, device_id, is_total, path, depth)
         VALUES ('s1', $1, $2, $3, $1, $4, $5, $6, $7)`,
        [id, parent, kind, meter, total, `/s1/${id}/`, depth.get(id)],
      );
    }
  };
  /** Per series: the value and the meter it came from, or the error. */
  const read = async (node: string, keys = ['v_an', 'v_ab', 'pf_total']) => {
    const series = keys.map((k) => `node:${node}:${k}`).join(',');
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/trends?series=${encodeURIComponent(series)}&from=${FROM}&to=${TO}`,
    });
    expect(res.statusCode).toBe(200);
    return (res.json().series as TrendSeriesResult[]).map(
      (s) => s.error ?? [s.deviceId, s.points.find((p) => p.avg !== null)?.avg],
    );
  };
  const fromMain = [
    ['main', 231],
    ['main', 400],
    ['main', 0.93],
  ];
  const all = (error: string) => [error, error, error];

  const DEEP: Node[] = [
    ['site', null, 'site'],
    ['grid', 'site', 'supply'],
    ['xf', 'grid', 'transformer'],
    ['inc', 'xf', 'meter', 'main', true],
    ['area', 'xf', 'area'],
    ['f', 'area', 'meter', 'feeder'],
  ];

  it('every voltage and power factor of the site comes from the main meter', async () => {
    await tree(DEEP);
    const keys = Object.keys(VALUES).filter(
      (k) => (k.startsWith('v_') && k !== 'v_unbalance') || k === 'pf_total',
    );
    expect(await read('site', keys)).toEqual(keys.map((k) => ['main', VALUES[k]]));
  });

  it('frequency and unbalance of the site are not read from it: as before', async () => {
    await tree(DEEP);
    const keys = ['freq', '~v_unbalance', '~i_unbalance'];
    expect(await read('site', keys)).toEqual(all('no_total_meter'));
    expect(await read('site', ['v_unbalance'])).toEqual(['no_total_meter']);
    // current is added up over the meters below, here one: main's own reading, as before
    expect(await read('site', ['i_a'])).toEqual([['main', 10]]);
    await tree([...DEEP, ['xf2', 'grid', 'transformer'], ['inc2', 'xf2', 'meter', 'second', true]]);
    expect(await read('site', keys)).toEqual(all('no_total_meter'));
    // no sum is possible and no one meter stands in: never "several main meters"
    expect(await read('site', ['v_unbalance', 'i_a'])).toEqual([
      'no_total_meter',
      'no_total_meter',
    ]);
  });

  it('one main meter below: the site reads it; supply and transformer have no line', async () => {
    await tree(DEEP);
    expect(await read('site')).toEqual(fromMain);
    // an area's feeder never stands in; supply and transformer are not decided yet
    for (const node of ['grid', 'xf', 'area'])
      expect(await read(node)).toEqual(all('no_total_meter'));
  });

  it.each<[string, Node[], string[]]>([
    [
      'a transformer without a meter beside an area of an area',
      [
        ...DEEP.slice(0, 3),
        ['a', 'site', 'area'],
        ['b', 'a', 'area'],
        ['inc', 'b', 'meter', 'main', true],
      ],
      ['site', 'xf'],
    ],
    [
      'two areas below the transformer',
      [
        ...DEEP.slice(0, 3),
        ['a', 'xf', 'area'],
        ['b', 'a', 'area'],
        ['inc', 'b', 'meter', 'main', true],
      ],
      ['site', 'grid', 'xf'],
    ],
    [
      'an area beside an area without a meter',
      [
        ['site', null, 'site'],
        ['a', 'site', 'area'],
        ['inc', 'a', 'meter', 'main', true],
        ['b', 'site', 'area'],
      ],
      ['site'],
    ],
  ])("an area's Total is never drawn as the whole: %s", async (_name, rows, whole) => {
    await tree(rows);
    for (const node of whole) expect(await read(node)).toEqual(all('no_total_meter'));
  });

  it('an area Total beside the main meter: no line, and not "several"', async () => {
    await tree([
      ...DEEP.slice(0, 4),
      ['area', 'site', 'area'],
      ['t', 'area', 'meter', 'sub', true],
    ]);
    expect(await read('site')).toEqual(all('no_single_main_meter'));
    expect(await read('xf')).toEqual(all('no_total_meter'));
  });

  it('two main meters: no line, and the reason says so', async () => {
    await tree([...DEEP, ['xf2', 'grid', 'transformer'], ['inc2', 'xf2', 'meter', 'second', true]]);
    expect(await read('site')).toEqual(all('several_main_meters'));
    for (const node of ['grid', 'xf2']) expect(await read(node)).toEqual(all('no_total_meter'));
  });

  it('a switched-off main meter: neither a feeder nor a sub-total stands in', async () => {
    await tree(DEEP, ['main']);
    expect(await read('site')).toEqual(all('main_meter_off'));
    await tree([...DEEP.slice(0, 5), ['st', 'area', 'meter', 'sub', true]], ['main']);
    expect(await read('site')).toEqual(all('main_meter_off'));
    // the same with a second supply whose main meter is off
    await tree(
      [...DEEP, ['xf2', 'grid', 'transformer'], ['inc2', 'xf2', 'meter', 'second', true]],
      ['second'],
    );
    expect(await read('site')).toEqual(all('main_meter_off'));
    // frequency is not read from a main meter at all, so it says what it said before
    expect(await read('site', ['freq'])).toEqual(['no_total_meter']);
  });

  it("an area's Total that is off does not take the working main meter away", async () => {
    await tree([...DEEP, ['a', 'site', 'area'], ['t', 'a', 'meter', 'sub', true]], ['sub']);
    expect(await read('site')).toEqual(fromMain);
    // the old main meter, now the Total of an area of an area, switched off later
    await tree(
      [...DEEP, ['a', 'site', 'area'], ['b', 'a', 'area'], ['t', 'b', 'meter', 'second', true]],
      ['second'],
    );
    expect(await read('site')).toEqual(fromMain);
  });

  it('a meter beside the supply, not a main one: no answer for the whole', async () => {
    await tree([...DEEP, ['gen', 'site', 'meter', 'second']]);
    expect(await read('site')).toEqual(all('no_single_main_meter'));
  });

  it('a site with its own Total answers as before, however many meters are below', async () => {
    await tree([
      ['site', null, 'site'],
      ['inc', 'site', 'meter', 'main', true],
      ['xf', 'site', 'transformer'],
      ['inc2', 'xf', 'meter', 'second', true],
    ]);
    expect(await read('site')).toEqual(fromMain);
  });
});
