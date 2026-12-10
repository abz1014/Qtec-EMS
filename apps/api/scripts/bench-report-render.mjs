// Standalone benchmark of the PDF and XLSX renderers on synthetic models: render time and event-loop lag.
// Run after `pnpm --filter @qtech-ems/api build`:  node scripts/bench-report-render.mjs [rows ...]
// (default 1550 = 31 days x 50 meters, then 10000 = the row cap). It needs no database and writes no file.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'reports');
const { renderPdf } = require(join(dist, 'render', 'pdf.js'));
const { renderXlsx } = require(join(dist, 'render', 'xlsx.js'));

const model = (n) => ({
  title: 'Energy Usage',
  subtitle: 'Synthetic benchmark model',
  generatedAt: '2026-12-09T10:00:00+05:00',
  generatedBy: 'bench',
  meta: {
    siteName: 'Bench site',
    sourcesText: '50 meters',
    periodText: '31 days',
    rollupText: 'Daily',
  },
  kpis: Array.from({ length: 6 }, (_, i) => ({
    label: `KPI ${i + 1}`,
    value: String(1000 * (i + 1)),
    unit: 'kWh',
  })),
  chart: {
    kind: 'bar',
    categories: Array.from({ length: 31 }, (_, i) => `${i + 1} Dec`),
    series: [{ name: 'Energy', data: Array.from({ length: 31 }, (_, i) => 100 + ((i * 37) % 90)) }],
    yName: 'Energy',
    unit: 'kWh',
  },
  table: {
    headers: ['Period', 'Source', 'Energy (kWh)', 'Cost (PKR)', 'Peak (kW)', 'Note'],
    rows: Array.from({ length: n }, (_, i) => [
      `2026-12-${String((i % 31) + 1).padStart(2, '0')}`,
      `Feeder ${(i % 50) + 1}`,
      100 + ((i * 7) % 900) + 0.25,
      (100 + ((i * 7) % 900)) * 42,
      50 + ((i * 3) % 400),
      i % 97 === 0 ? 'partial' : null,
    ]),
    totalRow: ['Total', '', n * 550, n * 550 * 42, null, null],
  },
  subTables: [],
  notes: ['Synthetic data.'],
});

async function run(name, fn, rows) {
  const h = monitorEventLoopDelay({ resolution: 5 });
  h.enable();
  const t0 = performance.now();
  const buf = await fn(model(rows));
  const ms = performance.now() - t0;
  h.disable();
  const ns = (v) => (v / 1e6).toFixed(0);
  console.log(
    `${name.padEnd(5)} ${String(rows).padStart(6)} rows  ${ms.toFixed(0).padStart(6)} ms  ${(buf.length / 1048576).toFixed(2)} MiB` +
      `  loop lag p50 ${ns(h.percentile(50))} p99 ${ns(h.percentile(99))} max ${ns(h.max)} ms (5 ms timer; includes its own period)`,
  );
}

const sizes = process.argv.slice(2).map(Number).filter(Boolean);
await renderPdf(model(10)); // warm-up: loads fonts and ECharts once
for (const rows of sizes.length ? sizes : [1550, 10000]) {
  await run('xlsx', renderXlsx, rows);
  await run('pdf', renderPdf, rows);
}
