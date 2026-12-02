// Bundle-size budget (DOC-003 section 5): run after `pnpm build`.
//   shell + dashboard route JS (everything the first paint needs, ECharts chunk excluded)  <= 300 KB gzip
//   ECharts chunk                                                                           <=  350 KB gzip
// "KB" is 1000 bytes, matching what Vite prints. Exits 1 when a budget is exceeded.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const root = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const dist = path.resolve(root, process.env.BUNDLE_DIST ?? 'dist');
const BUDGET = { app: 300_000, echarts: 350_000 };

const indexPath = path.join(dist, 'index.html');
if (!fs.existsSync(indexPath)) {
  console.error(`check-bundle: ${indexPath} not found. Run "pnpm build" first.`);
  process.exit(2);
}
const html = fs.readFileSync(indexPath, 'utf8');
const gz = (file) => zlib.gzipSync(fs.readFileSync(file), { level: 9 }).length;
const toFile = (ref) => path.join(dist, ref.replace(/^\.?\//, '').replace(/^\//, ''));
const isEcharts = (f) => /^echarts[-.]/.test(path.basename(f));

// Everything index.html loads eagerly, plus its static import closure.
const queue = [...html.matchAll(/<(?:script|link)[^>]+(?:src|href)="([^"]+\.js)"/g)].map((m) =>
  toFile(m[1]),
);
const eager = new Set();
while (queue.length) {
  const f = queue.pop();
  if (eager.has(f) || !fs.existsSync(f)) continue;
  eager.add(f);
  const src = fs.readFileSync(f, 'utf8');
  for (const m of src.matchAll(/(?:from|import)\s*["']\.\/([^"']+\.js)["']/g))
    queue.push(path.join(path.dirname(f), m[1]));
}

// Lazy route chunks for the dashboard still count against the shell budget once routes are split.
const assets = path.join(dist, 'assets');
const all = fs.existsSync(assets)
  ? fs
      .readdirSync(assets)
      .filter((f) => f.endsWith('.js'))
      .map((f) => path.join(assets, f))
  : [];
for (const f of all) if (/(overview|dashboard)/i.test(path.basename(f))) eager.add(f);

const appFiles = [...eager].filter((f) => !isEcharts(f));
const echartsFiles = all.filter(isEcharts);
const sum = (files) => files.reduce((n, f) => n + gz(f), 0);
const app = sum(appFiles);
const ech = sum(echartsFiles);

const kb = (n) => `${(n / 1000).toFixed(1)} KB`;
const rows = [
  ['shell + dashboard JS (gzip, excl. ECharts)', app, BUDGET.app, appFiles],
  ['ECharts chunk (gzip)', ech, BUDGET.echarts, echartsFiles],
];
let failed = false;
for (const [label, size, limit, files] of rows) {
  const ok = size <= limit;
  failed ||= !ok;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}: ${kb(size)} / ${kb(limit)}`);
  for (const f of files) console.log(`        ${path.relative(dist, f)}  ${kb(gz(f))}`);
}
if (!echartsFiles.length) {
  console.error(
    'FAIL  no ECharts chunk found (manualChunks "echarts" missing?): budget cannot be verified',
  );
  failed = true;
}
process.exit(failed ? 1 : 0);
