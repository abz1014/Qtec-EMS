/**
 * `counters correct-unit` and migration 0030 (plan item F-5): the history of a counter the collector holds (its unit
 * or scale changed) is multiplied once and the counter is released. PostgreSQL only. The history is compressed, and
 * the database's decompression limit is set to 1, so the correction works only if it lifts the limit for its own
 * transaction. "Held" is what the collector's config sync writes: tag.meta.pending_unit and pending_factor.
 */
import { Client } from 'pg';
import { runCli, type CliIo } from '../src/cli/run';
import { correctUnitCommand, type CorrectionStep } from '../src/cli/unit-correction';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const D0 = Date.parse('2026-03-02T00:00:00Z');
const MIN = 60_000;
const DAY = 1440 * MIN;
const M = (n: number) => n * MIN;
const at = (ms: number) => new Date(D0 + ms).toISOString();

// stored in kWh: 731, 831, a 3 minute gap of 100, then a gap of 10 days (not spread)
const OLD: [number, number][] = [
  [0, 731],
  [M(1), 831],
  [M(4), 931],
  [10 * DAY, 1231],
];
// the collector's counter insert: nothing is stored for a held counter
const COLLECTOR_INSERT = `INSERT INTO counter_reading (time, tag_id, value, quality)
  SELECT $1, id, $3, 0 FROM tag WHERE id = $2 AND NOT meta ? 'pending_unit'`;

describe('one-off correction of a counter stored in the wrong unit (F-5)', () => {
  let fixture: Fixture;
  let c: Client;
  let tag: number;
  let other: number;

  const io = () => {
    const lines: string[] = [];
    const self: CliIo & { text: () => string } = {
      out: (l) => lines.push(l),
      err: (l) => lines.push(l),
      readPassword: async () => '',
      text: () => lines.join('\n'),
    };
    return self;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows;
  const readings = async (id: number) =>
    (
      await rows(`SELECT value::text FROM counter_reading WHERE tag_id = $1 ORDER BY time`, [id])
    ).map((r) => Number(r.value));
  const tagRow = async (id: number) =>
    (await rows(`SELECT unit, meta FROM tag WHERE id = $1`, [id]))[0];
  /** Everything stored for one counter, as text, to prove that nothing of it changed. */
  const dump = async (id: number) => {
    const out: unknown[] = [await tagRow(id)];
    for (const t of [
      'counter_reading',
      'energy_1m',
      'energy_unallocated',
      'energy_1h',
      'energy_1d',
    ])
      out.push(await rows(`SELECT x::text FROM ${t} x WHERE tag_id = $1 ORDER BY 1`, [id]));
    return JSON.stringify(out);
  };
  const audits = async () =>
    rows(`SELECT actor_name, target_id, detail FROM app.audit_event
           WHERE action = 'counter_unit_correction' ORDER BY id`);
  const insert = async (id: number, list: [number, number][]) => {
    for (const [ms, v] of list)
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality) VALUES ($1, $2, $3, 0)`,
        [at(ms), id, v],
      );
  };
  const counter = async (device: string, key: string, unit: string, meta: object = {}) =>
    (
      await rows(
        `INSERT INTO tag (device_id, key, unit, is_counter, meta) VALUES ($1, $2, $3, true, $4) RETURNING id`,
        [device, key, unit, JSON.stringify(meta)],
      )
    )[0].id as number;
  /** What the collector does when the template's unit or scale of a counter with history changes. */
  const hold = (id: number, unit: string, factor: string) =>
    c.query(
      `UPDATE tag SET meta = meta || jsonb_build_object('pending_unit', $2::text, 'pending_factor', $3::text)
        WHERE id = $1`,
      [id, unit, factor],
    );
  const refresh = async () => {
    for (const cagg of ['energy_1h', 'energy_1d'])
      await c.query(
        `CALL refresh_continuous_aggregate('${cagg}', '2026-02-01Z'::timestamptz, '2026-05-01Z'::timestamptz)`,
      );
  };
  const connect = async () => {
    const x = new Client({ connectionString: fixture.dsn });
    await x.connect();
    return x;
  };
  const correct = (id: number, factor: number) =>
    c.query(`SELECT ems_correct_counter_unit($1, $2, 'x', 'y')`, [id, factor]);

  const env = () => ({ DATABASE_URL: fixture.dsn, USERNAME: 'tester' });
  const APPLY = () =>
    new Map(
      Object.entries({
        meter: 'mtr-10',
        counter: 'e_import',
        'confirm-meter': 'mtr-10',
        'confirm-factor': '1000',
        reason: 'the meter counts kWh',
      }),
    );
  const cli = async (args: string[]) => {
    const x = io();
    const code = await runCli(['counters', 'correct-unit', ...args], env(), x);
    return { code, out: x.text() };
  };
  const BASE = ['--meter', 'mtr-10', '--counter', 'e_import'];
  const REAL = [
    ...BASE,
    '--apply',
    '--confirm-meter',
    'mtr-10',
    '--confirm-factor',
    '1000',
    '--reason',
    'wrong unit',
  ];

  beforeEach(async () => {
    fixture = await createFixture(adminDsn);
    c = await connect();
    await c.query(
      `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    await c.query(`UPDATE ems_gap_spread_setting SET effective_from = '2020-01-01Z'`);
    // the fixture's counter, given the unit it had before the collector stored Wh
    await c.query(
      `UPDATE tag SET unit = 'kWh', meta = '{"rollover_modulus": "4294967296"}'
        WHERE device_id = 'mtr-10' AND key = 'e_import'`,
    );
    tag = (await rows(`SELECT id FROM tag WHERE key = 'e_import'`))[0].id as number;
    other = await counter('mtr-11', 'e_import', 'kWh');
    await insert(tag, OLD);
    await insert(other, OLD);
    await c.query(`SELECT ems_compute_energy($1, $2)`, [at(-DAY), at(13 * DAY)]);
    await refresh();
    await c.query(`SELECT compress_chunk(ch, true) FROM show_chunks('counter_reading') ch`);
    await c.query(`SELECT compress_chunk(ch, true) FROM show_chunks('energy_1m') ch`);
    await hold(tag, 'Wh', '1000');
    const db = new URL(fixture.dsn).pathname.slice(1);
    await c.query(
      `ALTER DATABASE ${db} SET timescaledb.max_tuples_decompressed_per_dml_transaction = 1`,
    );
  });
  afterEach(async () => {
    await c?.end();
    await fixture?.drop();
  });

  /** The whole expected state after exactly one correction. */
  const expectCorrected = async () => {
    expect(await readings(tag)).toEqual([731000, 831000, 931000, 1231000]);
    const spread = await rows(
      `SELECT delta::text FROM energy_1m WHERE tag_id = $1 AND bucket >= $2 AND bucket < $3 ORDER BY bucket`,
      [tag, at(M(1)), at(M(4))],
    );
    expect(spread.map((r) => r.delta)).toEqual(['33333', '33333', '33334']);
    expect(
      (await rows(`SELECT delta::text FROM energy_unallocated WHERE tag_id = $1`, [tag]))[0].delta,
    ).toBe('300000');
    for (const t of ['energy_1m', 'energy_1h', 'energy_1d']) {
      const col = t === 'energy_1m' ? 'delta' : 'energy';
      const r = await rows(`SELECT sum(${col})::text AS s FROM ${t} WHERE tag_id = $1`, [tag]);
      expect([t, Number(r[0].s)]).toEqual([t, 200_000]);
    }
    expect(await tagRow(tag)).toEqual({ unit: 'Wh', meta: { counter_factor: '1000' } });
  };

  it('dry run shows the plan and changes nothing', async () => {
    const before = await dump(tag);
    const r = await cli(BASE);
    expect(r.code).toBe(0);
    expect(r.out).toContain('meter   mtr-10 (Meter 10)');
    expect(r.out).toContain('factor  1000');
    expect(r.out).toContain('831 -> 831000');
    expect(r.out).toContain('4 readings');
    expect(r.out).toContain('--confirm-factor 1000');
    expect(await dump(tag)).toBe(before);
    expect(await audits()).toEqual([]);
  });

  it('a real run needs the confirmation of meter and factor, and a reason', async () => {
    const before = await dump(tag);
    for (const drop of ['--confirm-meter', '--confirm-factor', '--reason']) {
      const i = REAL.indexOf(drop);
      const r = await cli([...REAL.slice(0, i), ...REAL.slice(i + 2)]);
      expect([drop, r.code]).toEqual([drop, 2]);
    }
    const wrong = REAL.map((a, i) => (REAL[i - 1] === '--confirm-factor' ? '1000000' : a));
    expect((await cli(wrong)).code).toBe(2);
    await expect(correct(tag, 1000000)).rejects.toThrow(/the factor to correct by is 1000/);
    expect(await dump(tag)).toBe(before);
  });

  it('corrects compressed history, releases the counter, leaves the other meter alone, refuses a second run', async () => {
    const otherBefore = await dump(other);
    const r = await cli(REAL);
    expect(r.out).toContain('audit entry written');
    expect(r.code).toBe(0);
    await expectCorrected();
    expect(await dump(other)).toBe(otherBefore);
    const a = await audits();
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({
      actor_name: 'cli:tester',
      target_id: 'mtr-10',
      detail: { counter: 'e_import', factor: 1000, fromUnit: 'kWh', toUnit: 'Wh' },
    });
    const after = await dump(tag);
    const again = await cli(REAL);
    expect(again.code).toBe(1);
    expect(again.out).toContain('corrected before');
    await expect(correct(tag, 1000)).rejects.toThrow(/not held/);
    expect(await dump(tag)).toBe(after);
    expect(await audits()).toHaveLength(1);
    // saving goes on in Wh: the next reading continues the corrected history, with no jump of 1000 times
    await c.query(COLLECTOR_INSERT, [at(10 * DAY + M(1)), tag, 1231500]);
    await c.query(`SELECT ems_compute_energy($1, $2)`, [at(10 * DAY), at(11 * DAY)]);
    const last = await rows(
      `SELECT delta::text FROM energy_1m WHERE tag_id = $1 ORDER BY bucket DESC LIMIT 1`,
      [tag],
    );
    expect(last[0].delta).toBe('500');
  });

  it.each<CorrectionStep>(['corrected', 'energy_1h', 'energy_1d'])(
    'interrupted after "%s", a second start finishes without multiplying twice',
    async (stop) => {
      const code = await correctUnitCommand(APPLY(), true, env(), io(), (s) => {
        if (s === stop) throw new Error('interrupted');
      });
      expect(code).toBe(1);
      expect(await audits()).toEqual([]);
      const dry = io();
      expect(await correctUnitCommand(APPLY(), false, env(), dry)).toBe(0);
      expect(dry.text()).toContain('not yet refreshed');
      expect(await correctUnitCommand(APPLY(), true, env(), io())).toBe(0);
      await expectCorrected();
      expect(await audits()).toHaveLength(1);
    },
  );

  it('interrupted inside the correction itself, nothing at all is changed', async () => {
    const before = await dump(tag);
    await c.query(`CREATE FUNCTION u2_stop() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'stopped half way'; END $$`);
    // fails after the tag, the readings and the minute energy have been updated
    await c.query(
      `CREATE TRIGGER u2_stop BEFORE UPDATE ON energy_unallocated FOR EACH ROW EXECUTE FUNCTION u2_stop()`,
    );
    const r = await cli(REAL);
    expect(r.out).toContain('stopped half way');
    expect(r.code).toBe(1);
    expect(await dump(tag)).toBe(before);
    await c.query(`DROP TRIGGER u2_stop ON energy_unallocated`);
    expect((await cli(REAL)).code).toBe(0);
    await expectCorrected();
  });

  it('the collector writing during the correction cannot mix units', async () => {
    const a = await connect();
    const b = await connect();
    try {
      // readings go to the current chunk, which is not compressed
      const now = () => new Date().toISOString();
      await b.query(`SET statement_timeout = '15s'`);
      await a.query('BEGIN');
      await a.query(`SELECT ems_correct_counter_unit($1, 1000, 'x', 'y')`, [tag]);
      // not committed yet: the collector still sees a held counter and stores nothing
      expect((await b.query(COLLECTOR_INSERT, [now(), tag, 1_240_000])).rowCount).toBe(0);
      await a.query('COMMIT');
      expect((await b.query(COLLECTOR_INSERT, [now(), tag, 1_240_000])).rowCount).toBe(1);
      expect(await readings(tag)).toEqual([731000, 831000, 931000, 1231000, 1240000]);
    } finally {
      await a.end();
      await b.end();
    }
  });

  it('refuses a counter that is not held, and a history that is already partly in the new unit', async () => {
    await expect(correct(other, 1000)).rejects.toThrow(/not held/);
    await insert(tag, [[11 * DAY, 1_232_000]]);
    const before = await dump(tag);
    await expect(correct(tag, 1000)).rejects.toThrow(/another unit/);
    expect(await dump(tag)).toBe(before);
  });

  it('a change of scale works the same way, and a later new hold can be corrected again', async () => {
    const id = await counter('mtr-10', 'e_tenth', 'Wh', { counter_factor: '100' });
    await insert(id, [
      [0, 5_000_000],
      [M(1), 5_010_000],
      [M(4), 5_110_000],
    ]);
    await c.query(`SELECT ems_compute_energy($1, $2)`, [at(-DAY), at(DAY)]);
    await hold(id, 'Wh', '0.1');
    await correct(id, 0.001);
    expect(await readings(id)).toEqual([5000, 5010, 5110]);
    const d = async () =>
      (await rows(`SELECT delta::text FROM energy_1m WHERE tag_id = $1 ORDER BY bucket`, [id])).map(
        (r) => r.delta,
      );
    expect(await d()).toEqual(['10', '33', '33', '34']);
    expect((await tagRow(id)).meta).toEqual({ counter_factor: '0.1' });
    expect((await tagRow(id)).unit).toBe('Wh');
    await c.query(`SELECT ems_finish_unit_correction(id) FROM ems_unit_correction`);
    await hold(id, 'Wh', '1');
    await correct(id, 10);
    expect(await readings(id)).toEqual([50000, 50100, 51100]);
    expect(await d()).toEqual(['100', '333', '333', '334']);
  });

  it('takes the pending rollover size in the same step', async () => {
    await c.query(
      `UPDATE tag SET meta = meta || '{"pending_rollover_modulus": "65536000"}' WHERE id = $1`,
      [tag],
    );
    await correct(tag, 1000);
    expect((await tagRow(tag)).meta).toEqual({
      counter_factor: '1000',
      rollover_modulus: '65536000',
    });
  });

  it('corrects with a factor of 1: a counter that had no unit is set to Wh', async () => {
    const id = (
      await rows(
        `INSERT INTO tag (device_id, key, is_counter) VALUES ('mtr-10', 'e_nounit', true) RETURNING id`,
      )
    )[0].id as number;
    await insert(id, [
      [0, 1000],
      [M(1), 201_000],
    ]);
    // 200 kWh in one minute, stored before the guard could judge it: without a unit nothing is judged
    await c.query(`UPDATE energy_guard_setting SET effective_from = '2020-01-01Z'`);
    await c.query(`SELECT ems_compute_energy($1, $2)`, [at(-DAY), at(DAY)]);
    expect(await rows('SELECT 1 FROM energy_held WHERE tag_id = $1', [id])).toEqual([]);
    await hold(id, 'Wh', '1');
    await correct(id, 1);
    expect(await readings(id)).toEqual([1000, 201_000]);
    expect(await tagRow(id)).toEqual({ unit: 'Wh', meta: {} });
    expect(
      (await rows('SELECT delta::text FROM energy_held WHERE tag_id = $1', [id])).map(
        (r) => r.delta,
      ),
    ).toEqual(['200000']);
    expect(
      await rows('SELECT old_unit, new_unit, factor::float8 AS f FROM ems_unit_correction'),
    ).toEqual([{ old_unit: null, new_unit: 'Wh', f: 1 }]);
  });

  it('a MWh counter is corrected; a PM5500 counter (already Wh, not held) is not touched', async () => {
    const mwh = await counter('mtr-11', 'e_mwh', 'MWh');
    const pm = await counter('mtr-11', 'e_pm5500', 'Wh');
    await insert(mwh, [
      [0, 5],
      [M(1), 6],
    ]);
    await insert(pm, [
      [0, 123_456_000],
      [M(1), 123_457_000],
    ]);
    await c.query(`SELECT ems_compute_energy($1, $2)`, [at(-DAY), at(DAY)]);
    await refresh();
    const before = await dump(pm);
    await hold(mwh, 'Wh', '1000000');
    await correct(mwh, 1_000_000);
    expect(await readings(mwh)).toEqual([5_000_000, 6_000_000]);
    expect((await tagRow(mwh)).meta).toEqual({ counter_factor: '1000000' });
    await expect(correct(pm, 1000)).rejects.toThrow(/not held/);
    expect(await dump(pm)).toBe(before);
  });

  it('computes a stretch with a rejected reading again up to a whole minute', async () => {
    await c.query(`UPDATE energy_guard_setting SET effective_from = '2020-01-01Z'`);
    const id = await counter('mtr-10', 'e_secs', 'Wh', { counter_factor: '1000' });
    // readings 30 s past the minute; the third is wrong and rejected
    await insert(id, [
      [30_000, 1_000_000],
      [M(1) + 30_000, 1_100_000],
      [M(2) + 30_000, 900_000_000],
      [M(3) + 30_000, 1_300_000],
      [M(4) + 30_000, 1_400_000],
    ]);
    await c.query(`SELECT ems_compute_energy($1, $2)`, [at(-DAY), at(DAY)]);
    await c.query(
      `SELECT ems_energy_review($1, (SELECT prev_time FROM energy_held WHERE tag_id = $1 AND cur_time = $2),
                                'reject', $2, 'engineer', 'wrong reading')`,
      [id, at(M(2) + 30_000)],
    );
    await hold(id, 'Wh', '1');
    await correct(id, 0.001);
    const sum = await rows(`SELECT sum(delta)::text AS s FROM energy_1m WHERE tag_id = $1`, [id]);
    expect(Number(sum[0].s)).toBe(400);
  });

  describe('with the Max kW guard (0029)', () => {
    // default limit 5000 kW x 1.5 = 125 kWh in one minute; judged from long before the test data
    let id: number;
    const guarded = async (meta: object, list: [number, number][]) => {
      await c.query(`UPDATE energy_guard_setting SET effective_from = '2020-01-01Z'`);
      id = await counter('mtr-10', 'e_guard', 'Wh', meta);
      await insert(id, list);
      await c.query(`SELECT ems_compute_energy($1, $2)`, [at(-DAY), at(DAY)]);
    };
    const heldAt = async () =>
      (
        await rows(`SELECT cur_time, delta::text FROM energy_held WHERE tag_id = $1 ORDER BY 1`, [
          id,
        ])
      )
        .map((r) => [(r.cur_time.getTime() - D0) / MIN, Number(r.delta)])
        .sort((x, y) => x[0] - y[0]);
    const counted = async () =>
      Number(
        (await rows(`SELECT sum(delta)::text AS s FROM energy_1m WHERE tag_id = $1`, [id]))[0].s,
      );
    const review = (cur: number, decision: string, rejected: number | null) =>
      c.query(
        `SELECT ems_energy_review($1, (SELECT prev_time FROM energy_held WHERE tag_id = $1 AND cur_time = $2),
                                  $3, $4, 'engineer', 'checked')`,
        [id, at(M(cur)), decision, rejected === null ? null : at(M(rejected))],
      );
    // stored 1000 times too big: every normal step of 1 kWh looks like 1 MWh and is held
    const BIG: [number, number][] = [
      [M(0), 1_000_000],
      [M(1), 1_100_000],
      [M(2), 2_100_000],
      [M(3), 2_200_000],
      [M(4), 9_200_000],
      [M(5), 2_400_000],
      [M(6), 3_400_000],
    ];
    const tooBig = async () => {
      await guarded({ counter_factor: '1000' }, BIG);
      await hold(id, 'Wh', '1');
    };

    it.each([
      ['not yet applied', false],
      ['already applied', true],
    ])('reviews %s: every unit of energy is counted exactly once', async (_name, applied) => {
      await tooBig();
      expect((await heldAt()).map((h) => h[0])).toEqual([2, 4, 6]);
      await review(2, 'accept', null);
      await review(4, 'reject', 4);
      // the recount that the late-data job does after a review
      if (applied)
        await c.query(`CALL ems_recompute_energy_range($1, $2, $3)`, [at(0), at(DAY), id]);

      await correct(id, 0.001);

      expect(await heldAt()).toEqual([]);
      expect(await counted()).toBe(3400 - 1000);
      expect((await rows('SELECT * FROM energy_held_open WHERE tag_id = $1', [id])).length).toBe(0);
      // the rejected reading stays out; both decisions exist again for the corrected values
      expect(
        (
          await rows(
            `SELECT count(*)::int AS n FROM energy_1m WHERE tag_id = $1 AND cur_time = $2`,
            [id, at(M(4))],
          )
        )[0].n,
      ).toBe(0);
      const carried = await rows(
        `SELECT decision, reviewed_by, cur_value::text FROM energy_guard_review
          WHERE tag_id = $1 AND note LIKE 'carried over%' ORDER BY cur_time`,
        [id],
      );
      expect(carried).toEqual([
        { decision: 'accept', reviewed_by: 'engineer', cur_value: '2100' },
        { decision: 'reject', reviewed_by: 'engineer', cur_value: '9200' },
      ]);
      // a later recount by the jobs gives the same answer
      await c.query(`SELECT ems_compute_energy($1, $2)`, [at(-DAY), at(DAY)]);
      expect(await counted()).toBe(2400);
    });

    it.each([
      ['reactive', 'VARh'],
      ['apparent', 'VAh'],
    ])('a %s energy counter is corrected like an active one', async (_name, unit) => {
      await guarded({ counter_factor: '1000' }, []);
      await c.query(`UPDATE tag SET unit = $2 WHERE id = $1`, [id, unit]);
      await insert(id, BIG);
      await c.query(`SELECT ems_compute_energy($1, $2)`, [at(-DAY), at(DAY)]);
      expect((await heldAt()).map((h) => h[0])).toEqual([2, 4, 6]);
      await review(2, 'accept', null);
      await review(4, 'reject', 4);
      await hold(id, unit, '1');
      await correct(id, 0.001);
      expect(await heldAt()).toEqual([]);
      expect(await counted()).toBe(2400);
      const carried = await rows(
        `SELECT cur_value::text, jump_kwh::float8 AS kilo, held_at IS NOT NULL AS held, unit, limit_source
           FROM energy_guard_review
          WHERE tag_id = $1 AND note LIKE 'carried over%' ORDER BY cur_time`,
        [id],
      );
      expect(carried[0]).toEqual({
        cur_value: '2100',
        kilo: 1,
        held: true,
        unit,
        limit_source: 'default',
      });
      expect(carried).toHaveLength(2);
    });

    it('"meter replaced" that would now be counted is refused and nothing changes', async () => {
      await tooBig();
      await review(2, 'meter_replaced', null);
      const before = await dump(id);
      await expect(correct(id, 0.001)).rejects.toThrow(/meter replaced/);
      expect(await dump(id)).toBe(before);
      expect((await heldAt()).map((h) => h[0])).toEqual([2, 4, 6]);
    });

    it('a jump that is only impossible in the right unit is held after the correction', async () => {
      // stored in kWh: 1 kWh, then 200 kWh in one minute (impossible), then 1 kWh
      await guarded({}, [
        [M(0), 1000],
        [M(1), 1001],
        [M(2), 1201],
        [M(3), 1202],
      ]);
      expect(await heldAt()).toEqual([]);
      await hold(id, 'Wh', '1000');
      await correct(id, 1000);
      expect(await heldAt()).toEqual([[2, 200_000]]);
      expect(await counted()).toBe(2000);
    });
  });

  it('migration 0030 goes down and up again and keeps the record of what was corrected', async () => {
    expect((await cli(REAL)).code).toBe(0);
    const fn = async () =>
      (await rows(`SELECT to_regproc('ems_correct_counter_unit') IS NOT NULL AS x`))[0].x;
    await c.end();
    fixture.migrate('down', 1);
    c = await connect();
    expect(await fn()).toBe(false);
    expect(await rows('SELECT tag_id FROM ems_unit_correction')).toEqual([{ tag_id: tag }]);
    fixture.migrate('up', 1);
    expect(await fn()).toBe(true);
    await expect(correct(tag, 1000)).rejects.toThrow(/not held/);
  });
});
