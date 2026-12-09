// Cost maths is in site time (Asia/Karachi): it must give the same answer whatever the machine time zone is.
import { spawnSync } from 'node:child_process';

let failed = false;
for (const tz of ['UTC', 'America/Los_Angeles']) {
  console.log(`\n=== jest with TZ=${tz}`);
  const r = spawnSync('pnpm', ['exec', 'jest', 'src/cost', 'src/reports'], {
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, TZ: tz },
  });
  if (r.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
