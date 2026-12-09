// The unit tests must not depend on the wall clock: run the whole suite with `Date` shifted to moments that have
// broken tests before (see src/test-clock.ts). Not part of CI by default; run it after touching time handling.
import { spawnSync } from 'node:child_process';

const MOMENTS = [
  ['mid-day', '2027-01-15T12:00:00+05:00'],
  ['just after midnight PKT', '2026-12-10T02:00:00+05:00'],
  ['early morning, before 06:00 PKT', '2026-12-10T05:30:00+05:00'],
  ['month boundary', '2027-02-01T00:30:00+05:00'],
];
let failed = false;
for (const [label, at] of MOMENTS) {
  console.log(`\n=== vitest with the clock at ${at} (${label})`);
  const r = spawnSync('pnpm', ['exec', 'vitest', 'run'], {
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, QTECH_FAKE_NOW: at },
  });
  if (r.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
