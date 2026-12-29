import { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { HeldEnergy, HeldEnergyPage } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/** Minute `m` of 10 March 2025, UTC. */
const t = (m: number) => new Date(Date.parse('2025-03-10T00:00:00Z') + m * 60_000).toISOString();

/**
 * Held readings at a place with replaced meters (F-11, R5-5). At the place "Compressor": PM-07 (`a`) up to minute
 * 30, PM-31 (`b`) from minute 40, and in the chain tests PM-50 (`c`) after it. The links go straight into the
 * database. Each jump is named by its meter and the minute of its earlier reading.
 */
describe('held readings: replaced meters', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let db: Client;
  const tags = new Map<string, number>();
  const NAMES: Record<string, string> = { a: 'PM-07', b: 'PM-31', c: 'PM-50', d: 'PM-90' };
  /** meter, earlier and later reading of the jump */
  const JUMPS: [string, number, number][] = [
    ['a', 10, 11], // in its time
    ['a', 29, 45], // began at the place, ends after the change
    ['a', 35, 36], // after it left
    ['b', 5, 6], // on the bench
    ['b', 39, 41], // began before its start, ends in its time
    ['b', 50, 51], // in its time
    ['d', 20, 21], // in no link
  ];

  const jumpName = (h: HeldEnergy) =>
    `${h.deviceId}${(Date.parse(h.previous.time) - Date.parse(t(0))) / 60_000}`;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    await db.query(
      `SELECT alter_job(job_id, next_start => now() + interval '1 day')
         FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    await db.query(`INSERT INTO site (id, name) VALUES ('s9', 'Swap site')`);
    for (const [i, id] of Object.keys(NAMES).entries()) {
      await db.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ($1, 's9', $2, 'generic', $3, 'tcp1', true)`,
        [id, NAMES[id], 40 + i],
      );
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO tag (device_id, key, unit, is_counter, meta)
         VALUES ($1, 'e_act_del', 'kWh', true, '{}') RETURNING id`,
        [id],
      );
      tags.set(id, rows[0]!.id);
    }
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const node = (id: string, parentId: string | null, kind: string, deviceId?: string) => ({
      id,
      parentId,
      kind,
      name: id === 'place' ? 'Compressor' : id,
      ...(deviceId ? { deviceId } : {}),
    });
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: { 'if-match': '0', 'content-type': 'application/json' },
      payload: JSON.stringify({
        siteId: 's9',
        nodes: [
          node('plant9', null, 'site'),
          node('area9', 'plant9', 'area'),
          node('place', 'area9', 'meter', 'b'),
        ],
      }),
    });
    expect(put.statusCode).toBe(200);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await db?.end();
    await fixture?.drop();
  });

  const hold = (meter: string, prev: number, cur: number) =>
    db.query(
      `INSERT INTO energy_held (tag_id, prev_time, cur_time, prev_value, cur_value, delta,
         span_minutes, status, jump_kwh, limit_kw, tolerance, limit_source)
       VALUES ($1, $2, $3, 1, 900001, 900000, 1, 0, 900000, 5000, 1.5, 'default')`,
      [tags.get(meter), t(prev), t(cur)],
    );

  beforeEach(async () => {
    await db.query('DELETE FROM app.meter_replacement');
    await db.query('DELETE FROM app.device_retirement');
    // decisions are never deleted by the product: the test empties them between its cases
    await db.query('ALTER TABLE energy_guard_review DISABLE TRIGGER USER');
    await db.query('DELETE FROM energy_guard_review');
    await db.query('ALTER TABLE energy_guard_review ENABLE TRIGGER USER');
    await db.query('DELETE FROM energy_held');
    await db.query('DELETE FROM ems_late_range');
    await db.query(`UPDATE device SET enabled = true WHERE site_id = 's9'`);
    for (const j of JUMPS) await hold(...j);
  });

  const retire = async (id: string, at: number) => {
    await db.query(`UPDATE device SET enabled = false WHERE id = $1`, [id]);
    await db.query(`INSERT INTO app.device_retirement (device_id, retired_at) VALUES ($1, $2)`, [
      id,
      t(at),
    ]);
  };
  const link = (oldId: string, newId: string, end: number, start: number) =>
    db.query(
      `INSERT INTO app.meter_replacement (id, site_id, node_id, old_device_id, new_device_id, old_end_at, new_start_at)
       VALUES (gen_random_uuid(), 's9', 'place', $1, $2, $3, $4)`,
      [oldId, newId, t(end), t(start)],
    );
  const swap = async (retired = true) => {
    await link('a', 'b', 30, 40);
    if (retired) await retire('a', 30);
  };

  const get = async <T>(url: string): Promise<T> => {
    const res = await app.inject({ method: 'GET', url: `/api/v1${url}` });
    expect([url, res.statusCode]).toEqual([url, 200]);
    return res.json() as T;
  };
  const held = async (query = '') => get<HeldEnergyPage>(`/energy-guard/held?pageSize=200${query}`);
  const listed = async (query = '') => (await held(query)).items.map(jumpName).sort();
  const notes = async (ids: string, from = 0, to = 60) =>
    (
      await get<{ notes: string[] }>(
        `/energy-guard/report-notes?deviceIds=${ids}&from=${t(from)}&to=${t(to)}`,
      )
    ).notes;
  const heldLine = (n: number, names: string) =>
    n === 1
      ? `1 reading was held for review when this report was made (${names}). It is not counted.`
      : `${n} readings were held for review when this report was made (${names}). They are not counted.`;
  const ALL = ['a10', 'a29', 'a35', 'b39', 'b5', 'b50', 'd20'];

  it('without links: the list and the notes as before', async () => {
    expect(await listed()).toEqual(ALL);
    expect(await listed('&deviceId=b')).toEqual(['b39', 'b5', 'b50']);
    const { items } = await held();
    expect(items.every((h) => !('place' in h))).toBe(true);
    expect(await notes('b')).toEqual([heldLine(3, 'Compressor')]);
  });

  it('keeps every waiting jump in the list and its count', async () => {
    await swap();
    expect(await listed()).toEqual(ALL);
    expect((await held()).total).toBe(7);
  });

  it('lists a place with the jumps its old meter began there', async () => {
    await swap();
    const place = ['a10', 'a29', 'b39', 'b5', 'b50'];
    // bench jumps stay listed under their own meter
    expect(await listed('&deviceId=b')).toEqual(place);
    expect(await listed('&deviceIds=b,d')).toEqual([...place, 'd20']);
    // an old meter asked alone is the work list of that meter
    expect(await listed('&deviceId=a')).toEqual(['a10', 'a29', 'a35']);
    expect((await held('&deviceId=b')).total).toBe(5);
    expect((await held(`&deviceId=b&from=${t(20)}&to=${t(60)}`)).total).toBe(3);
  });

  it('names the place with the old meter and says where each jump counts', async () => {
    await swap();
    const byName = new Map((await held()).items.map((h) => [jumpName(h), h]));
    const seen = (n: string) => [byName.get(n)!.deviceName, byName.get(n)!.place];
    expect(seen('a10')).toEqual([
      'Compressor (PM-07)',
      { deviceId: 'b', since: null, until: t(30) },
    ]);
    expect(seen('a29')).toEqual([
      'Compressor (PM-07)',
      { deviceId: 'b', since: null, until: t(30) },
    ]);
    expect(seen('a35')).toEqual(['PM-07', { deviceId: null, since: null, until: t(30) }]);
    expect(seen('b5')).toEqual(['PM-31', { deviceId: null, since: t(40), until: null }]);
    // minute 40, after its start, counts at the place
    expect(seen('b39')).toEqual(['PM-31', { deviceId: 'b', since: t(40), until: null }]);
    expect(seen('b50')).toEqual(['PM-31', { deviceId: 'b', since: t(40), until: null }]);
    expect(seen('d20')).toEqual(['PM-90', undefined]);
    const one = await get<HeldEnergy>(`/energy-guard/held/${byName.get('a10')!.id}`);
    expect(one.deviceName).toBe('Compressor (PM-07)');
  });

  it('notes a place with each meter for its own time only', async () => {
    await swap();
    expect(await notes('b')).toEqual([heldLine(4, 'Compressor, Compressor (PM-07)')]);
    // the old meter alone: its time at the place; the place asked with it: nothing twice
    expect(await notes('a')).toEqual([heldLine(2, 'Compressor (PM-07)')]);
    expect(await notes('a,b')).toEqual([heldLine(4, 'Compressor, Compressor (PM-07)')]);
    expect(await notes('b,d')).toEqual([heldLine(5, 'Compressor, Compressor (PM-07), PM-90')]);
    // a period after the change holds nothing of the old meter
    expect(await notes('b', 30, 60)).toEqual([heldLine(2, 'Compressor')]);
    expect(await notes('b', 0, 30)).toEqual([heldLine(2, 'Compressor (PM-07)')]);
  });

  it('keeps the link end when the old meter is switched on again or has no date', async () => {
    await swap(false);
    expect(await notes('b')).toEqual([heldLine(4, 'Compressor, Compressor (PM-07)')]);
    expect(await notes('a')).toEqual([heldLine(2, 'Compressor (PM-07)')]);
  });

  it('notes the old meter up to the end of its link, also when its retirement date is earlier', async () => {
    await link('a', 'b', 30, 40);
    await retire('a', 20);
    expect(await notes('a')).toEqual([heldLine(2, 'Compressor (PM-07)')]);
    expect(await notes('b', 25, 30)).toEqual([heldLine(1, 'Compressor (PM-07)')]);
  });

  it('leaves out a jump that begins exactly where the old meter ends', async () => {
    await db.query('DELETE FROM energy_held');
    await swap();
    await hold('a', 30, 31);
    const [item] = (await held('&deviceId=a')).items;
    expect(item!.place).toEqual({ deviceId: null, since: null, until: t(30) });
    expect(await listed('&deviceId=b')).toEqual([]);
    expect(await notes('b')).toEqual([]);
  });

  it('names a meter once when the place has the name of the meter', async () => {
    await swap();
    await db.query(
      `UPDATE app.hierarchy_node SET name = 'PM-07' WHERE site_id = 's9' AND id = 'place'`,
    );
    try {
      const { items } = await held('&deviceId=a');
      expect(items.find((h) => jumpName(h) === 'a10')!.deviceName).toBe('PM-07');
      expect(await notes('a')).toEqual([heldLine(2, 'PM-07')]);
    } finally {
      await db.query(
        `UPDATE app.hierarchy_node SET name = 'Compressor' WHERE site_id = 's9' AND id = 'place'`,
      );
    }
  });

  it('takes the name of a place from its own site, when another site has the same node id', async () => {
    await swap();
    await db.query(
      `INSERT INTO app.hierarchy_node (site_id, id, parent_id, kind, name, device_id, is_total, path, depth)
       VALUES ('s1', 'place', NULL, 'site', 'Another site', NULL, false, '/s1/place/', 0)`,
    );
    try {
      const { items } = await held('&deviceId=a');
      expect(items.find((h) => jumpName(h) === 'a10')!.deviceName).toBe('Compressor (PM-07)');
      expect(await notes('a')).toEqual([heldLine(2, 'Compressor (PM-07)')]);
    } finally {
      await db.query(`DELETE FROM app.hierarchy_node WHERE site_id = 's1' AND id = 'place'`);
    }
  });

  it('takes the meters of a chain one after the other, and ignores an undone link', async () => {
    await swap();
    await link('b', 'c', 55, 60);
    await retire('b', 55);
    await hold('b', 57, 58);
    await hold('c', 59, 61);
    await hold('c', 70, 71);
    await db.query(`UPDATE app.hierarchy_node SET device_id = 'c' WHERE id = 'place'`);
    try {
      expect(await listed('&deviceId=c')).toEqual(['a10', 'a29', 'b39', 'b50', 'c59', 'c70']);
      expect(await notes('c', 0, 90)).toEqual([
        heldLine(6, 'Compressor, Compressor (PM-07), Compressor (PM-31)'),
      ]);
      await db.query(
        `UPDATE app.meter_replacement SET undone_at = now() WHERE old_device_id = 'b'`,
      );
      expect(await listed('&deviceId=c')).toEqual(['c59', 'c70']);
      // the link before it still stands: b has the jumps of a again
      expect(await listed('&deviceId=b')).toEqual(['a10', 'a29', 'b39', 'b5', 'b50', 'b57']);
    } finally {
      await db.query(`UPDATE app.hierarchy_node SET device_id = 'b' WHERE id = 'place'`);
    }
  });

  it('notes a decision that waits for its recount, and lists it, for its place only', async () => {
    await swap();
    await db.query('DELETE FROM energy_held');
    for (const [meter, prev, cur] of JUMPS)
      await db.query(
        `INSERT INTO energy_guard_review (tag_id, device_id, decision, prev_time, prev_value, cur_time,
           cur_value, jump_kwh, limit_kw, tolerance, reviewed_by, note)
         VALUES ($1, $2, 'accept', $3, 1, $4, 900001, 900000, 5000, 1.5, 'x', 'x')`,
        [tags.get(meter), meter, t(prev), t(cur)],
      );
    for (const id of tags.values())
      await db.query(
        `INSERT INTO ems_late_range (kind, tag_id, t_from, t_to) VALUES ('counter', $1, $2, $3)`,
        [id, t(0), t(60)],
      );
    const waiting = (n: number) =>
      `${n} decisions on held readings were not in the totals yet when this report was made.`;
    expect(await notes('b')).toEqual([waiting(4)]);
    expect(await notes('a')).toEqual([waiting(2)]);
    const log = await get<HeldEnergyPage>('/energy-guard/reviews?deviceId=b');
    expect(log.items.map(jumpName).sort()).toEqual(['a10', 'a29', 'b39', 'b5', 'b50']);
    expect(log.items.find((h) => jumpName(h) === 'a10')!.deviceName).toBe('Compressor (PM-07)');
  });

  it.each(['accept', 'reject'])(
    '%s works for a jump of the retired old meter',
    async (decision) => {
      await swap();
      const item = (await held('&deviceId=a')).items.find((h) => jumpName(h) === 'a10')!;
      const res = await app.inject({
        method: 'POST',
        url: `/api/v1/energy-guard/held/${item.id}/review`,
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({
          decision,
          ...(decision === 'reject' ? { wrongReading: 'current' } : {}),
          note: 'checked',
          previousValue: item.previous.value,
          currentValue: item.current.value,
        }),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().deviceName).toBe('Compressor (PM-07)');
      expect((await held()).total).toBe(6);
    },
  );

  it('does not name a jump in a period that ends before its meter started', async () => {
    await db.query('DELETE FROM energy_held');
    await link('a', 'b', 30, 30);
    await retire('a', 30);
    await hold('b', 20, 50);
    expect(await notes('b', 0, 30)).toEqual([]);
    expect(await notes('b', 0, 31)).toEqual([heldLine(1, 'Compressor')]);
  });

  // by hand: 6,030 kWh over the minutes 00:20 to 00:49 is 201 kWh a minute; the 20 from the change on are 4,020
  it('notes a jump that the new meter began before its start, until the place counts its energy', async () => {
    await db.query('DELETE FROM energy_held');
    await db.query(`UPDATE energy_guard_setting SET effective_from = '2000-01-01+00'`);
    await db.query(`UPDATE ems_gap_spread_setting SET effective_from = '2000-01-01+00'`);
    await db.query(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       VALUES ($1, $3, 100, 0), ($2, $3, 6130, 0)`,
      [t(20), t(50), tags.get('b')],
    );
    await link('a', 'b', 30, 30);
    await retire('a', 30);
    const refresh = async () => {
      for (const cagg of ['energy_1h', 'energy_1d'])
        await db.query(
          `CALL refresh_continuous_aggregate('${cagg}', '2025-03-01+00'::timestamptz, '2025-04-01+00'::timestamptz)`,
        );
    };
    await db.query('SELECT ems_compute_energy_tag($1, $2::timestamptz, now())', [
      tags.get('b'),
      t(19),
    ]);
    await refresh();
    const placeKwh = async () => {
      const r = await get<{ devices: { deviceId: string; total: number | null }[] }>(
        `/energy/nodes?grain=hour&from=${t(0)}&to=${t(60)}`,
      );
      return r.devices.find((d) => d.deviceId === 'b')?.total ?? 0;
    };

    expect(await listed('&deviceId=b')).toEqual(['b20']);
    expect(await notes('b')).toEqual([heldLine(1, 'Compressor')]);
    expect(await placeKwh()).toBe(0);

    const [item] = (await held('&deviceId=b')).items;
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/energy-guard/held/${item!.id}/review`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        decision: 'accept',
        note: 'checked',
        previousValue: item!.previous.value,
        currentValue: item!.current.value,
      }),
    });
    expect(res.statusCode).toBe(200);
    expect(await notes('b')).toEqual([
      '1 decision on a held reading was not in the totals yet when this report was made.',
    ]);
    expect(await placeKwh()).toBe(0);

    await db.query(`CALL ems_late_data_job(0, '{}'::jsonb)`);
    await refresh();
    expect(await notes('b')).toEqual([]);
    expect(await placeKwh()).toBe(4020);
  });
});
