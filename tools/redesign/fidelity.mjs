#!/usr/bin/env node
// Fidelity harness: screenshots the same route in the mockup (static server) and in the app, then compares
// element boxes (+/-4 px) and pixels (pixelmatch; <= 3 % with charts masked, <= 8 % unmasked).
//
//   pnpm fidelity --app http://127.0.0.1:5304            compare the app with the mockup
//   pnpm fidelity --self                                 mockup vs mockup (harness self-test, expects 0 %)
//   pnpm fidelity --shoot                                only capture mockup baselines
// Options: --routes 01,05  --sizes 1920x1080,1366x768  --out <dir>  --mockup-dir <dir>  --mockup-port 5305
//          --full-page  --clock <ISO>  --app-query "fixture=mockup"  --ref-shots <dir of NN-*.png>  --settle <ms>
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { capture, DEFAULT_CLOCK } from './lib/capture.mjs';
import { compareBoxes, DEFAULT_THRESHOLDS, diffImages, evaluate, maskShare, REQUIRED_SPECS } from './lib/compare.mjs';
import { buildHtml, buildMarkdown } from './lib/report.mjs';
import { parseSize, routeUrl, selectRoutes, SIZES } from './lib/routes.mjs';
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
  },
});

if (!o.app && !o.self && !o.shoot) {
  console.error('Give --app <base url>, --self or --shoot. See the header of tools/redesign/fidelity.mjs.');
  process.exit(2);
}

const routes = selectRoutes(o.routes?.split(',').filter(Boolean));
const sizes = o.sizes ? o.sizes.split(',').map(parseSize) : SIZES;
const settleMs = Number(o.settle);
const thresholds = DEFAULT_THRESHOLDS;
const out = path.resolve(o.out);
const sizeName = (s) => `${s.width}x${s.height}`;
const write = async (rel, buf) => {
  await mkdir(path.dirname(path.join(out, rel)), { recursive: true });
  await writeFile(path.join(out, rel), buf);
};

const mockup = await startStaticServer(o['mockup-dir'], Number(o['mockup-port']));
const browser = await chromium.launch();
let exitCode = 0;
try {
  const results = [];
  const refResults = [];
  for (const route of routes) {
    for (const size of sizes) {
      const common = { size, steps: route.steps, clock: o.clock, settleMs, fullPage: o['full-page'] };
      const m = await capture(browser, { ...common, kind: 'mockup', url: routeUrl(route, mockup.url, 'mockup') });
      const mFile = `mockup/${route.id}-${route.name}@${sizeName(size)}.png`;
      await write(mFile, m.png);
      console.log(`shot mockup ${route.id} ${sizeName(size)}`);

      if (o.shoot) continue;
      const a = o.self
        ? await capture(browser, { ...common, kind: 'mockup', url: routeUrl(route, mockup.url, 'mockup') })
        : await capture(browser, { ...common, kind: 'app', url: routeUrl(route, o.app, 'app', o['app-query']) });
      const aFile = `${o.self ? 'self' : 'app'}/${route.id}-${route.name}@${sizeName(size)}.png`;
      await write(aFile, a.png);

      const volatile = [...m.volatileRects, ...a.volatileRects];
      const chartMasks = [...volatile, ...m.chartRects, ...a.chartRects];
      const masked = diffImages(m.png, a.png, { masks: chartMasks, threshold: thresholds.pixelmatchThreshold });
      const unmasked = diffImages(m.png, a.png, { masks: volatile, threshold: thresholds.pixelmatchThreshold });
      const boxes = compareBoxes(m.boxes, a.boxes, thresholds.boxTolerancePx, route.noLibrary ? REQUIRED_SPECS.filter((n) => n !== 'library') : REQUIRED_SPECS);
      const pngSize = (await import('pngjs')).PNG.sync.read(m.png);
      const maskShares = {
        mockup: maskShare([...volatile, ...m.chartRects], pngSize.width, pngSize.height),
        app: maskShare([...volatile, ...a.chartRects], pngSize.width, pngSize.height),
      };
      const verdict = evaluate({ boxes, masked, unmasked, maskShares }, route.maskCap ? { ...thresholds, maxMaskedSharePct: route.maskCap } : thresholds);
      const dFile = `diff/${route.id}-${route.name}@${sizeName(size)}.png`;
      if (masked.diffPng) await write(dFile, masked.diffPng);
      results.push({
        id: route.id,
        name: route.name,
        size: sizeName(size),
        verdict,
        boxes,
        maskShares,
        masked: { pct: masked.pct, diffPixels: masked.diffPixels },
        unmasked: { pct: unmasked.pct, diffPixels: unmasked.diffPixels },
        files: { mockup: mFile, app: aFile, diff: masked.diffPng ? dFile : null },
      });
      console.log(`${verdict.ok ? 'pass' : 'FAIL'} ${route.id} ${sizeName(size)} boxes-failing=${verdict.boxFailures} masked=${masked.pct.toFixed(2)}% unmasked=${unmasked.pct.toFixed(2)}%`);

      if (o['ref-shots'] && route.ref && size.width === 1920) {
        try {
          const ref = await readFile(path.join(o['ref-shots'], route.ref));
          const r = diffImages(ref, m.png, { masks: m.volatileRects, threshold: thresholds.pixelmatchThreshold });
          refResults.push({ id: route.id, name: route.name, pct: r.pct, note: r.sizeMismatch ? 'size mismatch' : undefined });
        } catch (e) {
          refResults.push({ id: route.id, name: route.name, pct: 100, note: `unreadable: ${e.message}` });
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
