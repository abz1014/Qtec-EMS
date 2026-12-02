// Runs the @qa Playwright project. `--dev` targets the Vite dev server so React development warnings are visible.
// Cleans the previous report first so stale fragments never leak into summary.md. Extra args go to Playwright.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const args = process.argv.slice(2);
const dev = args.includes('--dev');
const env = { ...process.env, ...(dev ? { QA_SERVER: 'dev' } : {}) };
const out = path.join(root, 'e2e', env.QA_OUT ?? (dev ? 'qa-report-dev' : 'qa-report'));
fs.rmSync(out, { recursive: true, force: true });

const res = spawnSync(
  'pnpm',
  ['exec', 'playwright', 'test', '--project=qa', ...args.filter((a) => a !== '--dev')],
  { cwd: root, env, stdio: 'inherit', shell: true },
);
const summary = path.join(out, 'summary.md');
if (fs.existsSync(summary)) console.log(`\nQA summary: ${summary}`);
process.exit(res.status ?? 1);
