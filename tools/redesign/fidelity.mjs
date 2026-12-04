#!/usr/bin/env node
// Fidelity harness: screenshots the same route in the mockup (static server) and in the app, then compares
// element boxes (+/-4 px) and pixels (pixelmatch; <= 3 % with charts masked, <= 8 % unmasked).
//
//   pnpm fidelity --app http://127.0.0.1:5304            compare the app with the mockup
//   pnpm fidelity --self                                 mockup vs mockup (harness self-test, expects 0 %)
//   pnpm fidelity --shoot                                only capture mockup baselines
// Options: --routes 01,05  --sizes 1920x1080,1366x768  --out <dir>  --mockup-dir <dir>  --mockup-port 5305
//          --route-config <dir>  run the per-route config files (apps/web/e2e/fidelity/routes) instead of the plain route list
//          --full-page  --clock <ISO>  --app-query "fixture=mockup"  --ref-shots <dir of NN-*.png>  --settle <ms>
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { capture, DEFAULT_CLOCK } from './lib/capture.mjs';
import { DEFAULT_THRESHOLDS, diffImages } from './lib/compare.mjs';
import { loadRouteConfigs, plainJob } from './lib/config.mjs';
import { parseDeviations } from './lib/deviations.mjs';
import { buildHtml, buildMarkdown } from './lib/report.mjs';
import { parseSize, routeUrl, selectRoutes } from './lib/routes.mjs';
import { checkJob, sizeName, stemOf } from './lib/run.mjs';
import { startStaticServer } from './lib/server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');

const { values: o } = parseArgs({
  options: {
    app: { type: 'string' },
    self: { type: 'boolean', default: false },
    shoot: { type: 'boolean', default: false },
    routes: { type: 'string' },
    sizes: { type: 'string' },
    out: { type: 'string', default: path.join(repoRoot, 'fidelity-report') },
    'mockup-dir': { type: 'string', default: path.join(here, 'mockup-snapshot') },
    'mockup-port': { type: 'string', default: '5305' },
    clock: { type: 'string', default: DEFAULT_CLOCK },
    'app-query': { type: 'string', default: 'fixture=mockup' },
    'ref-shots': { type: 'string' },
    settle: { type: 'string', default: '1500' },
    'full-page': { type: 'boolean', default: false },
    'route-config': { type: 'string' },
  },
});

if (!o.app && !o.self && !o.shoot) {
  console.error('Give --app <base url>, --self or --shoot. See the header of tools/redesign/fidelity.mjs.');
  process.exit(2);
}

const settleMs = Number(o.settle);
const thresholds = DEFAULT_THRESHOLDS;
const out = path.resolve(o.out);
const write = async (rel, buf) => {
  await mkdir(path.dirname(path.join(out, rel)), { recursive: true });
  await writeFile(path.join(out, rel), buf);
};

// Jobs: one per route config file (--route-config), else one per ROUTES entry (--routes).
const wanted = o.routes?.split(',').filter(Boolean);
let jobs;
if (o['route-config']) {
  jobs = await loadRouteConfigs(path.resolve(o['route-config']));
  if (wanted) jobs = jobs.filter((j) => wanted.includes(j.id) || wanted.includes(j.route.id));
  if (jobs.length === 0) {
    console.error(`no route configs selected from ${o['route-config']}`);
    process.exit(2);
  }
} else {
  jobs = selectRoutes(wanted).map((r) => plainJob(r, o['app-query']));
}
if (o.sizes) for (const j of jobs) j.sizes = o.sizes.split(',').map(parseSize);
const deviations = parseDeviations(await readFile(path.join(repoRoot, 'docs', 'redesign', 'deviations.md'), 'utf8'));

const mockup = await startStaticServer(o['mockup-dir'], Number(o['mockup-port']));
const browser = await chromium.launch();
let exitCode = 0;
try {
  const results = [];
  const refResults = [];
  for (const job of jobs) {
    for (const size of job.sizes) {
      if (o.shoot) {
        const m = await capture(browser, { size, steps: job.route.steps, clock: o.clock, settleMs, fullPage: o['full-page'], kind: 'mockup', url: routeUrl(job.route, mockup.url, 'mockup') });
        await write(`mockup/${stemOf(job, size)}.png`, m.png);
        console.log(`shot mockup ${job.id} ${sizeName(size)}`);
        continue;
      }
      const { result, pngs } = await checkJob(browser, {
        job,
        size,
        mockupBase: mockup.url,
        app: o.self ? null : { base: o.app, query: job.query },
        clock: o.clock,
        settleMs,
        fullPage: o['full-page'],
        thresholds,
        deviations,
      });
      await write(result.files.mockup, pngs.mockup);
      await write(result.files.app, pngs.app);
      if (pngs.diff) await write(result.files.diff, pngs.diff);
      results.push(result);
      const v = result.verdict;
      console.log(`${v.ok ? 'pass' : 'FAIL'} ${job.id} ${result.size} boxes-failing=${v.boxFailures} masked=${result.masked.pct.toFixed(2)}% unmasked=${result.unmasked.pct.toFixed(2)}%${result.waived.length ? ` waived=${result.waived.map((w) => w.row).join('+')}` : ''}`);

      if (o['ref-shots'] && job.route.ref && size.width === 1920 && !job.clip) {
        try {
          const ref = await readFile(path.join(o['ref-shots'], job.route.ref));
          const r = diffImages(ref, pngs.mockup, { masks: [], threshold: thresholds.pixelmatchThreshold });
          refResults.push({ id: job.id, name: job.name, pct: r.pct, note: r.sizeMismatch ? 'size mismatch' : undefined });
        } catch (e) {
          refResults.push({ id: job.id, name: job.name, pct: 100, note: `unreadable: ${e.message}` });
        }
      }
    }
  }
  if (!o.shoot) {
    const meta = {
      when: new Date().toISOString(),
      mockupLabel: path.relative(repoRoot, path.resolve(o['mockup-dir'])) || o['mockup-dir'],
      appLabel: o.self ? 'mockup (self-test)' : o.app,
      clock: o.clock,
      refResults,
    };
    await write('report.md', buildMarkdown({ meta, results, thresholds }));
    await write('report.html', buildHtml({ meta, results, thresholds }));
    await write('results.json', JSON.stringify({ meta, thresholds, results }, null, 2));
    const failed = results.filter((r) => !r.verdict.ok).length;
    console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'}: ${results.length - failed}/${results.length} route x size passed`);
    console.log(`report: ${path.join(out, 'report.html')}`);
    exitCode = failed === 0 ? 0 : 1;
  }
} finally {
  await browser.close();
  await mockup.close();
}
process.exit(exitCode);
