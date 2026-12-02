// Runs the timing benchmarks (src/**/*.perf.test.ts) on their own, single worker, so other tests cannot skew them.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const res = spawnSync(
  'pnpm',
  ['exec', 'vitest', 'run', '--no-file-parallelism', 'perf', ...process.argv.slice(2)],
  {
    cwd: root,
    env: { ...process.env, QTECH_BENCH: '1' },
    stdio: 'inherit',
    shell: true,
  },
);
process.exit(res.status ?? 1);
