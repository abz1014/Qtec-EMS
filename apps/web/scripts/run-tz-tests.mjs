// Time-sensitive unit tests must pass whatever the browser time zone is: all times are site time (Asia/Karachi).
import { spawnSync } from 'node:child_process';

const FILES = [
  'src/shared/lib/time.test.ts',
  'src/design/charts',
  'src/features/diagrams/device',
  'src/features/energy',
  'src/features/events',
  'src/features/dashboards/gadgets',
  'src/shared/api/mock',
  'src/features/reports',
];
let failed = false;
for (const tz of ['UTC', 'America/New_York', 'Pacific/Auckland']) {
  console.log(`\n=== vitest with TZ=${tz}`);
  const r = spawnSync('pnpm', ['exec', 'vitest', 'run', ...FILES], {
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, TZ: tz },
  });
  if (r.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
