import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENERGY_JOB_INTERVAL_MIN, ENERGY_SETTLE_MIN } from '@qtech-ems/contracts';

/** Owner answer D2 (2026-12-18): the "not judged yet" time after an hour follows the energy job's schedule. */
describe('the energy job interval and the settle time', () => {
  const dir = join(__dirname, '..', '..', '..', '..', 'db', 'migrations');
  const jobMinutes = (): number[] => {
    const out: number[] = [];
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.up.sql'))) {
      const sql = readFileSync(join(dir, f), 'utf8');
      for (const m of sql.matchAll(
        /add_job\(\s*'ems_energy_recent_job'\s*,\s*INTERVAL\s*'(\d+)\s*minutes?'/gi,
      ))
        out.push(Number(m[1]));
    }
    return out;
  };

  it('the contracts constant is the interval the migration schedules ems_energy_recent_job at', () => {
    expect(jobMinutes()).toEqual([ENERGY_JOB_INTERVAL_MIN]);
  });
  it('the settle time is two runs of the job', () => {
    expect(ENERGY_SETTLE_MIN).toBe(2 * ENERGY_JOB_INTERVAL_MIN);
  });
});
