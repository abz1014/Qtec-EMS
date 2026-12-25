/**
 * `counters correct-unit` and migration 0030 (plan item F-5): the history of a counter the collector holds (its unit
 * or scale changed) is multiplied once and the counter is released. PostgreSQL only. The history is compressed, and
 * the database's decompression limit is set to 1, so the correction works only if it lifts the limit for its own
 * transaction. "Held" is what the collector's config sync writes: tag.meta.pending_unit and pending_factor.
 */
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { AUDIT_ACTION_LABELS } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { PgUnitCorrectionRepository } from '../src/app-db/pg-unit-correction.repositories';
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

/** Every migration from 0030 on: "down" by this many removes 0030 whatever was added after it. */
const from0030 = readdirSync(resolve(__dirname, '..', '..', '..', 'db', 'migrations')).filter(
  (f) => f.endsWith('.up.sql') && Number(f.slice(0, 4)) >= 30,
).length;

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
    // old readings are queued for a recount; here the late-data job has already dealt with them
    await c.query(`DELETE FROM ems_late_range WHERE tag_id = $1`, [id]);
  };
  /** A reading that arrives late and is still queued for the recount. */
  const late = (id: number, ms: number, v: number) =>
    c.query(`INSERT INTO counter_reading (time, tag_id, value, quality) VALUES ($1, $2, $3, 0)`, [
      at(ms),
      id,
      v,
    ]);
  const recounted = () => c.query(`CALL ems_late_data_job(0, '{}')`);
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
    expect(r.out).toContain("times are in the site's time zone (Asia/Karachi)");
    expect(r.out).toContain('2026-03-02 05:01:00  831 kWh -> 831000 Wh (= 831 kWh)');
    expect(r.out).toContain('4 readings');
    expect(r.out).toContain(
      'Check on the display of THIS meter (Meter 10): it must show about 1,231 kWh. If it does not, stop.',
    );
    expect(r.out).toContain(
      'Other meters with the same template are held too; check each one separately.',
    );
    expect(r.out.indexOf('held jumps:')).toBeGreaterThan(r.out.indexOf('831 kWh -> 831000 Wh'));
    expect(r.out).toContain('Take a backup');
    expect(r.out).toMatch(
      /\n {2}--apply --confirm-meter mtr-10 --confirm-factor 1000 --reason "<why>"$/,
    );
    expect(r.out).not.toContain('counter reset');
    expect(await dump(tag)).toBe(before);
    expect(await audits()).toEqual([]);
  });

  it('tells a counter that was never corrected to fix the template', async () => {
    const r = await cli(['--meter', 'mtr-11', '--counter', 'e_import']);
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      'there is nothing to correct. Fix the unit or scale in the meter template and start the collector first.',
    );
    expect(r.out).not.toContain('already corrected');
  });

  it('a counter held again after a correction: call the developer', async () => {
    const text = 'already corrected once and the collector holds it again. Call the developer';
    expect((await cli(BASE)).out).not.toContain(text);
    expect((await cli(REAL)).code).toBe(0);
    await hold(tag, 'Wh', '1');
    const r = await cli(BASE);
    expect(r.code).toBe(0);
    expect(r.out).toContain(text);
    expect(r.out).not.toContain('Nothing to do');
  });

  it('a real run needs the confirmation of meter and factor, and a reason', async () => {
    const before = await dump(tag);
    for (const drop of ['--confirm-meter', '--confirm-factor', '--reason']) {
      const i = REAL.indexOf(drop);
      const r = await cli([...REAL.slice(0, i), ...REAL.slice(i + 2)]);
      expect([drop, r.code]).toEqual([drop, 2]);
    }
    const otherMeter = REAL.map((a, i) => (REAL[i - 1] === '--confirm-meter' ? 'mtr-11' : a));
    expect((await cli(otherMeter)).code).toBe(2);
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
    expect(again.out).toContain(
      'Nothing to do: this counter was already corrected and the collector saves it again. Do not change the meter template. If the kWh on the meter page is wrong, call the developer.',
    );
    expect(again.out).not.toContain('Fix the unit');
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
      expect(await correctUnitCommand(APPLY(), false, env(), dry)).toBe(1);
      expect(dry.text()).toContain('not yet refreshed');
      expect(dry.text()).toContain('is not finished');
      expect(dry.text()).not.toContain('the words at the end');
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
    // the queue row is dropped, not counted: the correction's own recompute of the stretch must be right
    await c.query(`DELETE FROM ems_late_range WHERE tag_id = $1`, [id]);
    await hold(id, 'Wh', '1');
    await correct(id, 0.001);
    const sum = await rows(`SELECT sum(delta)::text AS s FROM energy_1m WHERE tag_id = $1`, [id]);
    expect(Number(sum[0].s)).toBe(400);
  });

  it('explains a wrong name, names an unknown option, and refuses SQL Server', async () => {
    const before = await dump(tag);
    const meter = await cli(['--meter', 'MTR-10', '--counter', 'e_import']);
    expect(meter.code).toBe(1);
    expect(meter.out).toContain('there is no meter "MTR-10" (capital and small letters count)');
    const key = await cli(['--meter', 'mtr-10', '--counter', 'e_imprt']);
    expect(key.code).toBe(1);
    expect(key.out).toContain(
      'meter "mtr-10" (Meter 10) has no counter "e_imprt"; its counters are: e_import',
    );
    const typo = await cli([...BASE, '--aply']);
    expect(typo.code).toBe(2);
    expect(typo.out).toContain('unknown option --aply');
    const x = io();
    expect(
      await runCli(['counters', 'correct-unit', ...REAL], { ...env(), DB_ENGINE: 'mssql' }, x),
    ).toBe(2);
    expect(x.text()).toContain('not available on SQL Server');
    expect(await dump(tag)).toBe(before);
  });

  it('tells a login without rights to use the owner login', async () => {
    const x = io();
    const url = `${fixture.dsn}${fixture.dsn.includes('?') ? '&' : '?'}options=-c%20role%3Dems_app_rw`;
    const code = await runCli(['counters', 'correct-unit', ...REAL], { DATABASE_URL: url }, x);
    expect(code).toBe(1);
    expect(x.text()).toContain('Use the database owner login');
  });

  it('labels the audit entry', () => {
    expect(AUDIT_ACTION_LABELS.counter_unit_correction).toBe('Stored meter unit corrected');
  });

  it('a busy database: a refresh is retried, then says to run again; a deadlock changes nothing', async () => {
    const busy = Object.assign(new Error('could not refresh due to a concurrent refresh'), {
      code: '55P03',
    });
    const before = await dump(tag);
    const deadlock = jest
      .spyOn(PgUnitCorrectionRepository.prototype, 'correct')
      .mockRejectedValueOnce(Object.assign(new Error('deadlock detected'), { code: '40P01' }));
    const a = io();
    expect(await correctUnitCommand(APPLY(), true, env(), a)).toBe(1);
    expect(a.text()).toContain('Nothing was changed');
    deadlock.mockRestore();
    expect(await dump(tag)).toBe(before);

    const refreshing = jest
      .spyOn(PgUnitCorrectionRepository.prototype, 'refresh')
      .mockRejectedValue(busy);
    const b = io();
    expect(await correctUnitCommand(APPLY(), true, env(), b, undefined, 0)).toBe(1);
    expect(b.text()).toContain('The values are corrected');
    expect(refreshing).toHaveBeenCalledTimes(5);
    refreshing.mockRestore();
    const once = jest
      .spyOn(PgUnitCorrectionRepository.prototype, 'refresh')
      .mockRejectedValueOnce(busy);
    expect(await correctUnitCommand(APPLY(), true, env(), io(), undefined, 0)).toBe(0);
    once.mockRestore();
    await expectCorrected();
    expect(await audits()).toHaveLength(1);
  });

  it('a deadlock during the refresh is retried, then says the values are corrected', async () => {
    const refreshing = jest
      .spyOn(PgUnitCorrectionRepository.prototype, 'refresh')
      .mockRejectedValue(Object.assign(new Error('deadlock detected'), { code: '40P01' }));
    const x = io();
    expect(await correctUnitCommand(APPLY(), true, env(), x, undefined, 0)).toBe(1);
    expect(x.text()).toContain('The values are corrected');
    expect(x.text()).toContain('Run the same command again');
    expect(x.text()).not.toContain('Nothing was changed');
    expect(refreshing).toHaveBeenCalledTimes(5);
    refreshing.mockRestore();
    expect((await cli(REAL)).code).toBe(0);
    await expectCorrected();
  });

  it('refuses a history whose newer or older part is already in the other unit, also at a factor of 100', async () => {
    for (const [name, factor, values] of [
      ['e_down', 1000, [730_000, 731_000, 732, 733]],
      ['e_up100', 100, [500, 501, 50_200]],
      ['e_down100', 100, [50_000, 50_100, 502]],
    ] as const) {
      const id = await counter('mtr-10', name, 'Wh');
      await insert(
        id,
        values.map((v, i) => [M(i), v]),
      );
      await hold(id, 'Wh', String(factor));
      await expect(correct(id, factor)).rejects.toThrow(/another unit/);
      expect(await readings(id)).toEqual(values);
    }
  });

  it('the dry run prints every counter reset, not a rollover', async () => {
    const id = await counter('mtr-10', 'e_reset', 'kWh', { rollover_modulus: '10000' });
    await insert(id, [
      [0, 9990],
      [M(1), 5],
      [M(2), 4000],
      [M(3), 3000],
    ]);
    await hold(id, 'Wh', '1000');
    const r = await cli(['--meter', 'mtr-10', '--counter', 'e_reset']);
    expect(r.code).toBe(0);
    expect(r.out.match(/counter reset at .*/g)).toEqual([
      'counter reset at 2026-03-02 05:03:00: check that the unit was the same before and after',
    ]);
  });

  it('a rollover minute is multiplied, and the rollover size follows', async () => {
    const id = await counter('mtr-10', 'e_roll', 'kWh', { rollover_modulus: '1000' });
    await insert(id, [
      [0, 990],
      [M(1), 995],
      [M(2), 5],
      [M(3), 8],
    ]);
    await c.query(`SELECT ems_compute_energy($1, $2)`, [at(-DAY), at(DAY)]);
    await c.query(
      `UPDATE tag SET meta = meta || '{"pending_rollover_modulus": "1000000"}' WHERE id = $1`,
      [id],
    );
    await hold(id, 'Wh', '1000');
    await correct(id, 1000);
    const r = await rows(
      `SELECT delta::text, status FROM energy_1m WHERE tag_id = $1 ORDER BY bucket`,
      [id],
    );
    expect(r).toEqual([
      { delta: '5000', status: 0 },
      { delta: '10000', status: 3 },
      { delta: '3000', status: 0 },
    ]);
  });

  it('rounds to the nearest whole unit, halves up', async () => {
    const id = await counter('mtr-10', 'e_round', 'Wh', { counter_factor: '1000' });
    await insert(id, [
      [0, 12_499],
      [M(1), 12_500],
      [M(2), 13_501],
    ]);
    await hold(id, 'Wh', '1');
    await correct(id, 0.001);
    expect(await readings(id)).toEqual([12, 13, 14]);
  });

  it('names a reading that would be too large, and changes nothing', async () => {
    const id = await counter('mtr-10', 'e_big', 'kWh');
    await insert(id, [
      [0, 5],
      [M(1), 1e17],
    ]);
    await hold(id, 'Wh', '1000');
    await expect(correct(id, 1000)).rejects.toThrow(
      /reading at 2026-03-02 05:01:00 \(value 100000000000000000\) is too large/,
    );
    expect(await readings(id)).toEqual([5, 1e17]);
  });

  it('refreshes the totals up to the last day of the history', async () => {
    await insert(tag, [[10 * DAY + M(1), 1240]]);
    await c.query(`SELECT ems_compute_energy($1, $2)`, [at(10 * DAY), at(11 * DAY)]);
    await refresh();
    expect((await cli(REAL)).code).toBe(0);
    for (const rollup of ['energy_1h', 'energy_1d']) {
      const r = await rows(
        `SELECT sum(energy)::text AS s FROM ${rollup} WHERE tag_id = $1 AND bucket >= $2`,
        [tag, at(9 * DAY)],
      );
      expect([rollup, r[0].s]).toEqual([rollup, '9000']);
    }
  });

  it('waits for the energy jobs', async () => {
    const jobs = await connect();
    try {
      await jobs.query(`SELECT pg_advisory_lock(297650028545)`);
      await c.query(`SET lock_timeout = '1s'`);
      await expect(correct(tag, 1000)).rejects.toThrow(/lock timeout/);
    } finally {
      await jobs.end();
    }
  });

  it('reads the counter again after the collector has changed what it asks for', async () => {
    const collector = await connect();
    try {
      await collector.query('BEGIN');
      await collector.query(
        `UPDATE tag SET meta = meta || '{"pending_factor": "100"}' WHERE id = $1`,
        [tag],
      );
      const running = correct(tag, 1000).then(
        () => 'corrected',
        (e: Error) => e.message,
      );
      await new Promise((r) => setTimeout(r, 1000));
      await collector.query('COMMIT');
      expect(await running).toContain('the factor to correct by is 100');
      expect(await readings(tag)).toEqual([731, 831, 931, 1231]);
    } finally {
      await collector.end();
    }
  });

  describe('the dry run refuses what the real run would refuse', () => {
    const CLOSING = 'run the same command again with these words at the end';
    /** Dry run and real run must give the same refusal; the dry run exits non-zero and changes nothing. */
    const both = async (id: number, key: string, factor: string, text: RegExp) => {
      const args = ['--meter', 'mtr-10', '--counter', key];
      const before = await dump(id);
      const dry = await cli(args);
      expect(dry.out).toMatch(text);
      expect(dry.code).not.toBe(0);
      expect(dry.out).not.toContain(CLOSING);
      expect(dry.out).not.toContain('Check on the display');
      const real = await cli([
        ...args,
        '--apply',
        '--confirm-meter',
        'mtr-10',
        '--confirm-factor',
        factor,
        '--reason',
        'r',
      ]);
      expect([real.code, real.out.match(text)?.[0]]).toEqual([dry.code, dry.out.match(text)?.[0]]);
      expect(await dump(id)).toBe(before);
    };
    const held = async (key: string, factor: string, values: number[]) => {
      const id = await counter('mtr-10', key, 'Wh');
      await insert(
        id,
        values.map((v, i) => [M(i), v]),
      );
      await hold(id, 'Wh', factor);
      return id;
    };

    it('an accepted history still prints the closing words and says the checks run again', async () => {
      const r = await cli(BASE);
      expect(r.code).toBe(0);
      expect(r.out).toContain('checks run again at the real run');
      expect(r.out).toContain(CLOSING);
    });

    it('two units, the newer part bigger', async () => {
      const id = await held('e_up', '1000', [730, 731, 732_000]);
      await both(id, 'e_up', '1000', /part of the history is in another unit.*/);
    });

    it('two units, the newer part smaller', async () => {
      const id = await held('e_down', '1000', [730_000, 731_000, 732]);
      await both(id, 'e_down', '1000', /part of the history is in another unit.*/);
    });

    it('a reading that would be too large', async () => {
      const id = await held('e_big', '1000', [5, 1e17]);
      await both(id, 'e_big', '1000', /the reading at .* is too large.*/);
    });

    it('a counter that is not held', async () => {
      const id = await counter('mtr-10', 'e_free', 'Wh');
      await both(id, 'e_free', '1000', /there is nothing to correct.*/);
    });

    it.each<[string, number[], string]>([
      ['kWh, factor 1000', [999_000, 999_900, 900], '1000'],
      ['0.1 kWh, factor 100', [980_000, 990_000, 6000], '100'],
    ])('an ordinary rollover is not a change of unit: %s', async (_name, values, factor) => {
      const id = await counter('mtr-10', 'e_roll', 'kWh', { rollover_modulus: '1000000' });
      await insert(
        id,
        values.map((v, i) => [i * 60 * MIN, v]),
      );
      await hold(id, 'Wh', factor);
      await c.query(
        `UPDATE tag SET meta = meta || jsonb_build_object('pending_rollover_modulus', $2::text) WHERE id = $1`,
        [id, `${factor}000000`],
      );
      expect((await cli(['--meter', 'mtr-10', '--counter', 'e_roll'])).code).toBe(0);
      await correct(id, Number(factor));
      expect(await readings(id)).toEqual(values.map((v) => v * Number(factor)));
    });

    it('a real change of unit downwards is still refused, also with a rollover size', async () => {
      const id = await counter('mtr-10', 'e_fall', 'kWh', { rollover_modulus: '1000000' });
      await insert(id, [
        [M(0), 400_000],
        [M(1), 401_000],
        [M(2), 401],
      ]);
      await hold(id, 'Wh', '1000');
      await both(id, 'e_fall', '1000', /part of the history is in another unit.*/);
    });

    it('a recount that is waiting', async () => {
      await late(tag, M(2), 880);
      await both(
        tag,
        'e_import',
        '1000',
        /A recount of this counter is waiting\. Nothing was changed; try again in 15 minutes\. After a long outage it can take a few hours\./,
      );
      await recounted();
      expect((await cli(BASE)).code).toBe(0);
    });

    it('lists a rollover that also looks like a change of unit, for a person to check', async () => {
      const id = await counter('mtr-10', 'e_hide', 'kWh', { rollover_modulus: '1000000' });
      // the unit fell by 1000 in the middle, but by the rollover size it is a rollover
      await insert(id, [
        [M(0), 730_000],
        [M(1), 731_000],
        [M(2), 732],
        [M(3), 733],
      ]);
      await hold(id, 'Wh', '1000');
      const r = await cli(['--meter', 'mtr-10', '--counter', 'e_hide']);
      expect(r.code).toBe(0);
      expect(r.out).toContain(
        'counter rollover at 2026-03-02 05:02:00: 731000 -> 732. Check that the unit was the same before and after; if you are not sure, stop and call the developer.',
      );
      expect(r.out).not.toContain('counter reset');
      // a counter without such a jump has no such line
      expect((await cli(BASE)).out).not.toContain('counter rollover');
    });

    it('lists a rollover whose values do not look like a change of unit', async () => {
      const id = await counter('mtr-10', 'e_long', 'kWh', { rollover_modulus: '1000000' });
      // a change of unit during a long gap: the reading after it is not about 1000 times smaller
      await insert(id, [
        [M(0), 730_000],
        [M(1), 731_000],
        [10 * DAY, 2100],
      ]);
      await hold(id, 'Wh', '1000');
      const r = await cli(['--meter', 'mtr-10', '--counter', 'e_long']);
      expect(r.code).toBe(0);
      expect(r.out).toContain(
        'counter rollover at 2026-03-12 05:00:00: 731000 -> 2100. Check that the unit was the same before and after',
      );
    });

    it.each<[string, object, number]>([
      ['reset', {}, 10],
      ['rollover', { rollover_modulus: '1000000' }, 900_000],
    ])('lists the first 5 counter %ss and counts the rest', async (what, meta, high) => {
      const id = await counter('mtr-10', 'e_many', 'kWh', meta);
      // seven times high, then low again
      await insert(
        id,
        Array.from({ length: 14 }, (_, i): [number, number] => [M(i), i % 2 ? 5 : high]),
      );
      await hold(id, 'Wh', '1000');
      const r = await cli(['--meter', 'mtr-10', '--counter', 'e_many']);
      expect(r.out.match(new RegExp(`counter ${what} at`, 'g'))).toHaveLength(5);
      expect(r.out).toContain(
        `... and 2 more counter ${what}s. Call the developer before you go on.`,
      );
    });

    it('prints the site time in a refusal, and what to do', async () => {
      const up = await held('e_up', '1000', [730, 731, 732_000]);
      const big = await held('e_big', '1000', [5, 1e17]);
      const end = 'Nothing was changed. Call the developer.';
      await expect(correct(up, 1000)).rejects.toThrow(
        `jump by this factor at 2026-03-02 05:02:00: part of the history is in another unit, so it cannot all be multiplied. ${end}`,
      );
      await expect(correct(big, 1000)).rejects.toThrow(
        `the reading at 2026-03-02 05:01:00 (value 100000000000000000) is too large to be stored after multiplying. ${end}`,
      );
    });

    it('a late reading waiting for another counter does not refuse this one', async () => {
      await late(other, M(2), 880);
      const queued = await rows(`SELECT tag_id FROM ems_late_range WHERE kind = 'counter'`);
      expect(queued).toEqual([{ tag_id: other }]);
      expect((await cli(BASE)).code).toBe(0);
      expect((await cli(REAL)).code).toBe(0);
      await expectCorrected();
    });

    it('a wrong factor', async () => {
      const before = await dump(tag);
      const dry = await cli([...BASE, '--confirm-factor', '100']);
      const real = await cli(REAL.map((a, i) => (REAL[i - 1] === '--confirm-factor' ? '100' : a)));
      expect([dry.code, real.code]).toEqual([2, 2]);
      expect(dry.out).toContain('--confirm-factor must be 1000');
      expect(real.out).toContain('--confirm-factor must be 1000');
      expect(dry.out).not.toContain(CLOSING);
      expect(await dump(tag)).toBe(before);
    });

    it('a "meter replaced" jump that would now be counted, or would become a counter reset', async () => {
      await c.query(`UPDATE energy_guard_setting SET effective_from = '2020-01-01Z'`);
      const replaced = async (key: string, meta: object, values: number[]) => {
        const id = await counter('mtr-10', key, 'Wh', meta);
        await insert(
          id,
          values.map((v, i) => [M(i), v]),
        );
        await c.query(`SELECT ems_compute_energy($1, $2)`, [at(-DAY), at(DAY)]);
        await c.query(
          `SELECT ems_energy_review($1, (SELECT prev_time FROM energy_held WHERE tag_id = $1),
                                    'meter_replaced', NULL, 'engineer', 'new meter')`,
          [id],
        );
        return id;
      };
      // 1000 times too big: 6000 kWh in a minute now, 6 kWh after the correction
      const big = await replaced('e_replaced', { counter_factor: '1000' }, [1_000_000, 7_000_000]);
      await hold(big, 'Wh', '1');
      await both(
        big,
        'e_replaced',
        '0.001',
        /the jump at 2026-03-02 05:00:00 was reviewed as "meter replaced".*would be counted.*Nothing was changed\. Call the developer\./,
      );
      // a rollover of 200 kWh; without a rollover size in the new setting it is a reset and not held
      const roll = await replaced(
        'e_replroll',
        { rollover_modulus: '1000000' },
        [900_000, 100_000],
      );
      await hold(roll, 'Wh', '1000');
      await both(
        roll,
        'e_replroll',
        '1000',
        /reviewed as "meter replaced".*would become a counter reset.*/,
      );
      const wide = await replaced(
        'e_replwide',
        { rollover_modulus: '1000000' },
        [900_000, 100_000],
      );
      await hold(wide, 'Wh', '1000');
      await c.query(
        `UPDATE tag SET meta = meta || '{"pending_rollover_modulus": "4294967296000"}' WHERE id = $1`,
        [wide],
      );
      await both(
        wide,
        'e_replwide',
        '1000',
        /reviewed as "meter replaced".*would become a counter reset.*/,
      );
    });

    it('writes nothing and takes no lock the collector or the energy job waits for', async () => {
      const other1 = await connect();
      const other2 = await connect();
      try {
        // the dry run finishes while the energy lock and the counter's row are held by others
        await other1.query(`SELECT pg_advisory_lock(297650028545)`);
        await other2.query('BEGIN');
        await other2.query(`SELECT 1 FROM tag WHERE id = $1 FOR UPDATE`, [tag]);
        const before = await dump(tag);
        expect((await cli(BASE)).code).toBe(0);
        await other2.query('ROLLBACK');
        await other1.query(`SELECT pg_advisory_unlock_all()`);
        expect(await dump(tag)).toBe(before);

        // and while the check's transaction is still open, both go on at once
        await other1.query('BEGIN READ ONLY');
        await other1.query(`SELECT ems_check_counter_unit($1)`, [tag]);
        await other2.query(`SET lock_timeout = '1s'`);
        await other2.query(COLLECTOR_INSERT, [new Date().toISOString(), other, 2000]);
        await other2.query(`UPDATE tag SET meta = meta WHERE id = $1`, [tag]);
        await other2.query(`SELECT ems_compute_energy($1, $2)`, [at(-DAY), at(13 * DAY)]);
        await other1.query('ROLLBACK');
      } finally {
        await other1.end();
        await other2.end();
      }
    });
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

    it('reviews: refused until recounted, then every unit of energy is counted exactly once', async () => {
      await tooBig();
      expect((await heldAt()).map((h) => h[0])).toEqual([2, 4, 6]);
      await review(2, 'accept', null);
      await review(4, 'reject', 4);
      await expect(correct(id, 0.001)).rejects.toThrow(/recount of this counter is waiting/);
      await recounted();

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
      await recounted();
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

    it('keeps "meter replaced" on a jump that is still above the limit', async () => {
      // 1 kWh, then 4000 kWh in one minute (held before and after), then 1 kWh
      await guarded({}, [
        [M(0), 1000],
        [M(1), 1001],
        [M(2), 5001],
        [M(3), 5002],
      ]);
      await c.query(`UPDATE tag SET unit = 'kWh' WHERE id = $1`, [id]);
      await c.query(`SELECT ems_compute_energy($1, $2)`, [at(-DAY), at(DAY)]);
      await review(2, 'meter_replaced', null);
      await hold(id, 'Wh', '1000');
      await correct(id, 1000);
      expect(await heldAt()).toEqual([[2, 4_000_000]]);
      expect(await counted()).toBe(2000);
    });

    it('with a factor of 1 the held list shows the size in the new unit', async () => {
      await guarded({}, []);
      await c.query(`UPDATE tag SET unit = 'kWh' WHERE id = $1`, [id]);
      await insert(id, [
        [M(0), 1000],
        [M(1), 201_000],
      ]);
      await c.query(`SELECT ems_compute_energy($1, $2)`, [at(-DAY), at(DAY)]);
      const kwh = async () =>
        (
          await rows(`SELECT jump_kwh::float8 AS k FROM energy_held_open WHERE tag_id = $1`, [id])
        ).map((r) => r.k);
      expect(await kwh()).toEqual([200_000]);
      await hold(id, 'Wh', '1');
      await correct(id, 1);
      expect(await kwh()).toEqual([200]);
    });

    it('looks for new jumps with the lowest limit the meter ever had', async () => {
      await guarded({}, [
        [M(0), 1000],
        [M(1), 1001],
        [M(2), 1101],
        [M(3), 1102],
      ]);
      // from 2021 on: 100 kW, so more than 2.5 kWh a minute is held; before that the default stays
      await c.query(
        `INSERT INTO energy_guard_limit (device_id, effective_from, max_kw, tolerance, source)
         VALUES ('mtr-10', '2021-01-01Z', 100, 1.5, 'entered')`,
      );
      await hold(id, 'Wh', '1000');
      await correct(id, 1000);
      expect(await heldAt()).toEqual([[2, 100_000]]);
    });

    it('a second correction copies only the reviews of the values as they are now', async () => {
      await tooBig();
      await review(2, 'accept', null);
      await recounted();
      await correct(id, 0.001);
      await c.query(`SELECT ems_finish_unit_correction(id) FROM ems_unit_correction`);
      await hold(id, 'Wh', '10');
      await correct(id, 10);
      const r = await rows(
        `SELECT cur_value::text AS v FROM energy_guard_review WHERE tag_id = $1 ORDER BY id`,
        [id],
      );
      expect(r.map((x) => x.v)).toEqual(['2100000', '2100', '21000']);
    });

    it('"meter replaced" that would now be counted is refused and nothing changes', async () => {
      await tooBig();
      await review(2, 'meter_replaced', null);
      const before = await dump(id);
      await expect(correct(id, 0.001)).rejects.toThrow(/meter replaced/);
      expect(await dump(id)).toBe(before);
      expect((await heldAt()).map((h) => h[0])).toEqual([2, 4, 6]);
    });

    // "meter replaced" on the one held jump of the counter
    const replacedOn = (cur: number) => review(cur, 'meter_replaced', null);
    const dryRun = () => cli(['--meter', 'mtr-10', '--counter', 'e_guard']);

    it('accepts a rollover that stays held, judged by the limit at the time of the jump', async () => {
      await guarded({ rollover_modulus: '1000000' }, []);
      await c.query(`UPDATE tag SET unit = 'kWh' WHERE id = $1`, [id]);
      await insert(id, [
        [M(0), 900_000],
        [M(1), 100_000],
      ]);
      await c.query(`SELECT ems_compute_energy($1, $2)`, [at(-DAY), at(DAY)]);
      await replacedOn(1);
      // later a far higher limit: it does not count for the old jump
      await c.query(
        `INSERT INTO energy_guard_limit (device_id, effective_from, max_kw, tolerance, source)
         VALUES ('mtr-10', '2026-06-01Z', 1000000000, 1.5, 'entered')`,
      );
      await hold(id, 'Wh', '1000');
      await c.query(
        `UPDATE tag SET meta = meta || '{"pending_rollover_modulus": "1000000000"}' WHERE id = $1`,
        [id],
      );
      const dry = await dryRun();
      expect([dry.code, dry.out]).toEqual([0, expect.stringContaining('these words at the end')]);
      await correct(id, 1000);
      expect(await heldAt()).toEqual([[1, 200_000_000]]);
    });

    it('judges "meter replaced" with the tolerance of the limit', async () => {
      // 1000 times too big: 40 MWh in a minute as stored, 40 kWh (2400 kW) in truth; 1000 kW x 3 allows 3000 kW
      await c.query(
        `INSERT INTO energy_guard_limit (device_id, effective_from, max_kw, tolerance, source)
         VALUES ('mtr-10', '2019-01-01Z', 1000, 3, 'entered')`,
      );
      await guarded({ counter_factor: '1000' }, [
        [M(0), 1_000_000],
        [M(1), 41_000_000],
      ]);
      await replacedOn(1);
      await hold(id, 'Wh', '1');
      const dry = await dryRun();
      expect([dry.code, dry.out]).toEqual([1, expect.stringContaining('would be counted')]);
    });

    it('judges "meter replaced" from the start of the guard only', async () => {
      await guarded({}, [
        [M(0), 1_000_000],
        [M(1), 50_000_000],
      ]);
      await replacedOn(1);
      await c.query(`UPDATE energy_guard_setting SET effective_from = '2026-05-01Z'`);
      await hold(id, 'Wh', '1000');
      const dry = await dryRun();
      expect([dry.code, dry.out]).toEqual([1, expect.stringContaining('would be counted')]);
    });

    it('undoes everything if a "meter replaced" jump does not stay held, whatever the check said', async () => {
      await tooBig();
      await review(2, 'meter_replaced', null);
      await c.query(
        `CREATE OR REPLACE FUNCTION ems_check_counter_unit(p_tag integer, p_factor numeric DEFAULT NULL)
         RETURNS void LANGUAGE plpgsql STABLE AS 'BEGIN END'`,
      );
      const before = await dump(id);
      await expect(correct(id, 0.001)).rejects.toThrow(
        /^Nothing was changed: the jump at 2026-03-02 05:0\d:00 reviewed .*did not stay held.*Call the developer\.$/,
      );
      expect(await dump(id)).toBe(before);
    });

    /** A failure shows what the database held at that moment (this test failed once and nothing was saved). */
    const showState = async (run: () => Promise<void>) => {
      try {
        await run();
      } catch (err) {
        const state: Record<string, unknown> = { id };
        for (const [name, sql] of Object.entries({
          counter_reading: `SELECT time, value FROM counter_reading WHERE tag_id = ${id} ORDER BY 1`,
          energy_1m: `SELECT bucket, delta, status, prev_time, cur_time FROM energy_1m WHERE tag_id = ${id} ORDER BY 1`,
          energy_held: `SELECT * FROM energy_held WHERE tag_id = ${id} ORDER BY cur_time`,
          energy_guard_limit: `SELECT * FROM energy_guard_limit ORDER BY 1, 2`,
          energy_guard_setting: `SELECT effective_from FROM energy_guard_setting`,
          tag: `SELECT * FROM tag WHERE id = ${id}`,
          ems_late_range: `SELECT * FROM ems_late_range ORDER BY id`,
          ems_unit_correction: `SELECT * FROM ems_unit_correction ORDER BY id`,
          running: `SELECT application_name, state, left(query, 80) AS query FROM pg_stat_activity
                     WHERE datname = current_database() AND pid <> pg_backend_pid()`,
        }))
          state[name] = await rows(sql).catch((e: Error) => e.message);
        (err as Error).message += `\n${JSON.stringify(state)}`;
        throw err;
      }
    };

    it('a jump that is only impossible in the right unit is held after the correction', async () =>
      showState(async () => {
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
      }));
  });

  it('migration 0030 goes down and up again and keeps the record of what was corrected', async () => {
    expect((await cli(REAL)).code).toBe(0);
    const fn = async () =>
      (await rows(`SELECT to_regproc('ems_correct_counter_unit') IS NOT NULL AS x`))[0].x;
    await c.end();
    fixture.migrate('down', from0030);
    c = await connect();
    expect(await fn()).toBe(false);
    expect(await rows('SELECT tag_id FROM ems_unit_correction')).toEqual([{ tag_id: tag }]);
    fixture.migrate('up', from0030);
    expect(await fn()).toBe(true);
    await expect(correct(tag, 1000)).rejects.toThrow(/not held/);
  });
});
