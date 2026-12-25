/**
 * `counters correct-unit` (plan item F-5, owner answer 68): multiply one counter's stored history once because it
 * was saved in the wrong unit. The database function of migration 0030 corrects the raw rows in one transaction;
 * this command then refreshes the hourly and daily rollups (not allowed inside a transaction) and finishes with the
 * audit entry. A second start after an interruption only does what is left.
 */
import {
  PgUnitCorrectionRepository,
  type CounterTag,
  type UnitCorrection,
} from '../app-db/pg-unit-correction.repositories';
import { isDbUnavailable } from '../common/all-exceptions.filter';
import type { CliIo } from './run';

export const CORRECT_UNIT_USAGE = `usage: counters correct-unit --meter <deviceId> --counter <key>                 dry run: shows what would change
         --apply --confirm-meter <deviceId> --confirm-factor <n> --reason <text>
Only for a counter the collector holds because its unit or scale changed; the dry run prints the factor.
Needs the database owner login in DATABASE_URL. PostgreSQL only. Take a backup first (see db/README.md).`;

const OPTIONS = ['meter', 'counter', 'confirm-meter', 'confirm-factor', 'reason'];
const ROLLUPS = ['energy_1h', 'energy_1d'];
const REFRESH_TRIES = 5;
/** Points after which a test stops the command, to prove that a second start finishes the job. */
export type CorrectionStep = 'corrected' | 'energy_1h' | 'energy_1d';

export async function correctUnitCommand(
  flags: Map<string, string>,
  apply: boolean,
  env: NodeJS.ProcessEnv,
  io: CliIo,
  afterStep: (step: CorrectionStep) => void = () => undefined,
  retryMs = 5000,
): Promise<number> {
  const unknown = [...flags.keys()].find((f) => !OPTIONS.includes(f));
  if (unknown !== undefined) {
    io.err(`unknown option --${unknown}`);
    io.err(CORRECT_UNIT_USAGE);
    return 2;
  }
  const meter = flags.get('meter')?.trim();
  const key = flags.get('counter')?.trim();
  if (!meter || !key) {
    io.err(CORRECT_UNIT_USAGE);
    return 2;
  }
  const engine = env.DB_ENGINE?.trim().toLowerCase() || 'postgres';
  if (engine !== 'postgres') {
    io.err('counters correct-unit is not available on SQL Server');
    return 2;
  }
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    io.err('DATABASE_URL is required');
    return 2;
  }
  const confirmed = Number(flags.get('confirm-factor'));
  const reason = flags.get('reason')?.trim();
  if (apply && (flags.get('confirm-meter') !== meter || !(confirmed > 0) || !reason)) {
    io.err(
      'A real run needs --confirm-meter (the same meter), --confirm-factor (the factor the dry run prints) and --reason.',
    );
    return 2;
  }

  let db: PgUnitCorrectionRepository | undefined;
  let writing = false; // inside the correction transaction
  try {
    db = await PgUnitCorrectionRepository.connect(databaseUrl);
    if (!apply) await db.readOnly();
    const tag = await db.counter(meter, key);
    if (!tag) {
      const found = await db.meter(meter);
      io.err(
        found
          ? `meter "${meter}" (${found.name}) has no counter "${key}"; its counters are: ${found.counters.join(', ') || 'none'}`
          : `there is no meter "${meter}" (capital and small letters count)`,
      );
      return 1;
    }
    io.out(`meter   ${meter} (${tag.name})`);
    io.out(`counter ${key} (tag ${tag.id}, stored unit ${tag.unit ?? 'none'})`);

    const last = await db.correctionOfTag(tag.id);
    if (last && !last.completed_at) {
      const done = Number(last.factor);
      io.out(
        `The stored values are already corrected (factor ${done}); the hourly and daily totals are not yet refreshed.`,
      );
      if (!apply) {
        io.err(
          'Dry run: nothing changed. An earlier correction of this counter is not finished. Run the same command with --apply --confirm-meter, --confirm-factor and --reason to finish it (no value is multiplied again).',
        );
        return 1;
      }
      if (!sameFactor(confirmed, done)) {
        io.err(`--confirm-factor must be ${done}`);
        return 2;
      }
      return await finish(db, last, io, afterStep, retryMs);
    }
    if (!tag.pending_unit || !tag.pending_factor) {
      io.err(
        last
          ? 'Nothing to do: this counter was already corrected and the collector saves it again. Do not change the meter template. If the kWh on the meter page is wrong, call the developer.'
          : 'Refused: the collector does not hold this counter, so there is nothing to correct. Fix the unit or scale in the meter template and start the collector first.',
      );
      return 1;
    }
    const factor = Number(tag.pending_factor) / Number(tag.counter_factor);
    io.out(`new unit ${tag.pending_unit}`);
    io.out(`factor  ${factor}`);
    // a factor given to a dry run is checked like the real one
    if (!apply && flags.has('confirm-factor') && !sameFactor(confirmed, factor)) {
      io.err(`--confirm-factor must be ${factor}`);
      return 2;
    }
    // a finished correction and held again: multiplying a second time may undo the first
    const again = last ? HELD_AGAIN : undefined;
    if (!apply) return await dryRun(db, tag, meter, key, factor, io, again);

    if (!sameFactor(confirmed, factor)) {
      io.err(`--confirm-factor must be ${factor}`);
      return 2;
    }
    if (again) io.out(again);
    const osUser = (env.USERNAME ?? env.USER ?? 'unknown').slice(0, 40);
    io.out('correcting the stored values (one transaction) ...');
    writing = true;
    const c = await db.correct(
      tag.id,
      flags.get('confirm-factor') as string,
      reason as string,
      `cli:${osUser}`,
    );
    writing = false;
    afterStep('corrected');
    return await finish(db, c, io, afterStep, retryMs);
  } catch (err) {
    const e = err as { message?: string; code?: string };
    if (writing && e.code === '40P01') {
      io.err(
        'Nothing was changed: the database was busy (usually compressing old data). Run the same command again.',
      );
      return 1;
    }
    io.err(e.message ?? String(err));
    // wherever the line broke, a second run finishes the job and multiplies nothing twice
    if (isDbUnavailable(err)) io.err('Run the same command again.');
    if (e.code === '42501') io.err('Use the database owner login for this command.');
    return 1;
  } finally {
    await db?.close().catch(() => undefined);
  }
}

const HELD_AGAIN =
  'This counter was already corrected once and the collector holds it again. Call the developer before you go on.';
/** The first few of a long list; a person cannot check hundreds. */
const LISTED = 5;
function list(lines: string[], what: string, io: CliIo): void {
  for (const line of lines.slice(0, LISTED)) io.out(line);
  if (lines.length > LISTED)
    io.out(`... and ${lines.length - LISTED} more ${what}. Call the developer before you go on.`);
}

const sameFactor = (a: number, b: number) => Math.abs(a - b) <= b * 1e-9;

/** Refreshes the rollups, waiting out another refresh of the same rollup (the hourly job). */
async function refresh(
  db: PgUnitCorrectionRepository,
  rollup: string,
  c: UnitCorrection,
  retryMs: number,
): Promise<boolean> {
  for (let i = 1; ; i++) {
    try {
      await db.refresh(rollup, c);
      return true;
    } catch (err) {
      const e = err as { message?: string; code?: string };
      // 40P01: the refresh and another job locked each other; the values are already corrected
      if (e.code !== '55P03' && e.code !== '40P01' && !/concurrent refresh/i.test(e.message ?? ''))
        throw err;
      if (i === REFRESH_TRIES) return false;
      await new Promise((r) => setTimeout(r, retryMs));
    }
  }
}

async function finish(
  db: PgUnitCorrectionRepository,
  c: UnitCorrection,
  io: CliIo,
  afterStep: (step: CorrectionStep) => void,
  retryMs: number,
): Promise<number> {
  for (const rollup of ROLLUPS) {
    io.out(`refreshing ${rollup} ...`);
    if (!(await refresh(db, rollup, c, retryMs))) {
      io.err(
        'The values are corrected; the totals are still being refreshed by the database. Run the same command again.',
      );
      return 1;
    }
    afterStep(rollup as CorrectionStep);
  }
  const r = await db.finish(c.id);
  io.out(
    `done: ${r.counter_rows} readings, ${r.energy_rows} energy rows and ${r.unallocated_rows} unallocated gaps corrected; audit entry written`,
  );
  return 0;
}

const number = (v: string) =>
  Number(v).toLocaleString('en-US', { maximumFractionDigits: 3, useGrouping: true });
const kiloUnit = (unit: string) =>
  /varh$/i.test(unit) ? 'kvarh' : /vah$/i.test(unit) ? 'kVAh' : 'kWh';

async function dryRun(
  db: PgUnitCorrectionRepository,
  tag: CounterTag,
  meter: string,
  key: string,
  factor: number,
  io: CliIo,
  warning: string | undefined,
): Promise<number> {
  const n = await db.preview(tag.id, tag.timezone);
  const range = n.first && n.last ? `, from ${n.first} to ${n.last}` : '';
  io.out(`times are in the site's time zone (${tag.timezone})`);
  io.out(
    `${n.readings} readings, ${n.energy} energy rows, ${n.unallocated} unallocated gaps${range}`,
  );
  const rows = [...(await db.sample(tag, 'first')), ...(await db.sample(tag, 'last'))];
  const unit = tag.unit ?? '(no unit)';
  const kilo = kiloUnit(tag.pending_unit as string);
  io.out('readings, now -> after the correction:');
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.time)) continue;
    seen.add(r.time);
    io.out(
      `  ${r.time}  ${r.value} ${unit} -> ${r.after} ${tag.pending_unit} (= ${number(r.kilo)} ${kilo})`,
    );
  }
  io.out(
    `held jumps: ${n.jumps} (judged again by the corrected values); reviews: ${n.reviews} (the same decision is kept)`,
  );
  list(
    (await db.resets(tag.id, tag.timezone)).map(
      (time) => `counter reset at ${time}: check that the unit was the same before and after`,
    ),
    'counter resets',
    io,
  );
  list(
    (await db.rollovers(tag.id, tag.timezone)).map(
      (r) =>
        `counter rollover at ${r.time}: ${r.before} -> ${r.after}. Check that the unit was the same before and after; if you are not sure, stop and call the developer.`,
    ),
    'counter rollovers',
    io,
  );
  // the same database function as the real run; a refusal is thrown and ends the dry run here
  await db.check(tag.id, null);
  const latest = rows.at(-1);
  if (latest) {
    io.out(
      `Check on the display of THIS meter (${tag.name}): it must show about ${number(latest.kilo)} ${kilo}. If it does not, stop. Other meters with the same template are held too; check each one separately.`,
    );
  }
  if (warning) io.out(warning);
  io.out('These checks run again at the real run, because new readings may arrive in between.');
  io.out(
    'Dry run: nothing changed. Take a backup, then run the same command again with these words at the end:',
  );
  io.out(`  --apply --confirm-meter ${meter} --confirm-factor ${factor} --reason "<why>"`);
  return 0;
}
