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
import type { CliIo } from './run';

export const CORRECT_UNIT_USAGE = `usage: counters correct-unit --meter <deviceId> --counter <key>                 dry run: shows what would change
         --apply --confirm-meter <deviceId> --confirm-factor <n> --reason <text>
Only for a counter the collector holds because its unit or scale changed; the dry run prints the factor.
Needs the database owner login in DATABASE_URL. PostgreSQL only. Take a backup first (see db/README.md).`;

const ROLLUPS = ['energy_1h', 'energy_1d'];
/** Points after which a test stops the command, to prove that a second start finishes the job. */
export type CorrectionStep = 'corrected' | 'energy_1h' | 'energy_1d';

export async function correctUnitCommand(
  flags: Map<string, string>,
  apply: boolean,
  env: NodeJS.ProcessEnv,
  io: CliIo,
  afterStep: (step: CorrectionStep) => void = () => undefined,
): Promise<number> {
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
  try {
    db = await PgUnitCorrectionRepository.connect(databaseUrl);
    const tag = await db.counter(meter, key);
    if (!tag) {
      io.err(`meter "${meter}" has no counter "${key}"`);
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
        io.out(
          'Dry run: nothing changed. Run again with --apply to finish (no value is multiplied again).',
        );
        return 0;
      }
      if (!sameFactor(confirmed, done)) {
        io.err(`--confirm-factor must be ${done}`);
        return 2;
      }
      await finish(db, last, io, afterStep);
      return 0;
    }
    if (!tag.pending_unit || !tag.pending_factor) {
      io.err(
        `Refused: the collector does not hold this counter, so there is nothing to correct${
          last ? ' (it was corrected before)' : ''
        }. Fix the unit or scale in the meter template and start the collector first.`,
      );
      return 1;
    }
    const factor = Number(tag.pending_factor) / Number(tag.counter_factor);
    io.out(`new unit ${tag.pending_unit}`);
    io.out(`factor  ${factor}`);
    if (!apply) return await dryRun(db, tag, meter, key, factor, io);

    if (!sameFactor(confirmed, factor)) {
      io.err(`--confirm-factor must be ${factor}`);
      return 2;
    }
    const osUser = (env.USERNAME ?? env.USER ?? 'unknown').slice(0, 40);
    io.out('correcting the stored values (one transaction) ...');
    const c = await db.correct(
      tag.id,
      flags.get('confirm-factor') as string,
      reason as string,
      `cli:${osUser}`,
    );
    afterStep('corrected');
    await finish(db, c, io, afterStep);
    return 0;
  } catch (err) {
    const e = err as { message?: string; code?: string };
    io.err(e.message ?? String(err));
    if (e.code === '42501') io.err('Use the database owner login for this command.');
    return 1;
  } finally {
    await db?.close().catch(() => undefined);
  }
}

const sameFactor = (a: number, b: number) => Math.abs(a - b) <= b * 1e-9;

async function finish(
  db: PgUnitCorrectionRepository,
  c: UnitCorrection,
  io: CliIo,
  afterStep: (step: CorrectionStep) => void,
): Promise<void> {
  for (const rollup of ROLLUPS) {
    io.out(`refreshing ${rollup} ...`);
    await db.refresh(rollup, c);
    afterStep(rollup as CorrectionStep);
  }
  const r = await db.finish(c.id);
  io.out(
    `done: ${r.counter_rows} readings, ${r.energy_rows} energy rows and ${r.unallocated_rows} unallocated gaps corrected; audit entry written`,
  );
}

async function dryRun(
  db: PgUnitCorrectionRepository,
  tag: CounterTag,
  meter: string,
  key: string,
  factor: number,
  io: CliIo,
): Promise<number> {
  const n = await db.preview(tag.id);
  const range =
    n.first && n.last ? `, from ${n.first.toISOString()} to ${n.last.toISOString()}` : '';
  io.out(
    `${n.readings} readings, ${n.energy} energy rows, ${n.unallocated} unallocated gaps${range}`,
  );
  io.out(
    `held jumps: ${n.jumps} (judged again by the corrected values); reviews: ${n.reviews} (the same decision is kept)`,
  );
  const pending = tag.pending_factor as string;
  const rows = [
    ...(await db.sample(tag.id, pending, tag.counter_factor, 'first')),
    ...(await db.sample(tag.id, pending, tag.counter_factor, 'last')),
  ];
  io.out('readings, now -> after the correction:');
  const seen = new Set<number>();
  for (const r of rows) {
    if (seen.has(r.time.getTime())) continue;
    seen.add(r.time.getTime());
    io.out(`  ${r.time.toISOString()}  ${r.value} -> ${r.after}`);
  }
  io.out('Dry run: nothing changed. Take a backup, then run:');
  io.out(
    `  counters correct-unit --meter ${meter} --counter ${key} --apply --confirm-meter ${meter} --confirm-factor ${factor} --reason "<why>"`,
  );
  return 0;
}
