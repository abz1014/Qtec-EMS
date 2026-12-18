import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PNG } from 'pngjs';
import { boxDelta, compareBoxes, diffImages, evaluate, maskedArea, normalizeMasks, DEFAULT_THRESHOLDS } from '../lib/compare.mjs';
import { ROUTES, routeUrl, selectRoutes, parseSize } from '../lib/routes.mjs';

const box = (x, y, width, height) => ({ x, y, width, height });
function solid(w, h, rgb, paint = []) {
  const p = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h; i++) {
    p.data[i * 4] = rgb[0];
    p.data[i * 4 + 1] = rgb[1];
    p.data[i * 4 + 2] = rgb[2];
    p.data[i * 4 + 3] = 255;
  }
  for (const r of paint) {
    for (let y = r.y; y < r.y + r.height; y++) for (let x = r.x; x < r.x + r.width; x++) {
      const i = (y * w + x) * 4;
      p.data[i] = 0; p.data[i + 1] = 0; p.data[i + 2] = 0;
    }
  }
  return PNG.sync.write(p);
}

test('boxDelta is the largest edge difference', () => {
  assert.equal(boxDelta(box(0, 0, 100, 40), box(0, 0, 100, 40)), 0);
  assert.equal(boxDelta(box(0, 0, 100, 40), box(3, -2, 104, 40)), 7);
});

test('compareBoxes honours the 4 px tolerance (inclusive)', () => {
  const m = { topbar: [box(0, 0, 1920, 42)] };
  assert.equal(compareBoxes(m, { topbar: [box(0, 0, 1920, 46)] })[0].ok, true);
  assert.equal(compareBoxes(m, { topbar: [box(0, 0, 1920, 46.5)] })[0].ok, false);
});

test('compareBoxes flags missing and extra elements', () => {
  const m = { gadget: [box(0, 0, 10, 10), box(20, 0, 10, 10)] };
  const r = compareBoxes(m, { gadget: [box(0, 0, 10, 10)] });
  assert.equal(r.filter((x) => !x.ok).length, 1);
  assert.match(r.find((x) => !x.ok).reason, /count mismatch/);
  assert.equal(compareBoxes({ topbar: [box(0, 0, 1, 1)] }, {})[0].ok, false);
});

test('normalizeMasks clamps to the image and drops empty rects', () => {
  const r = normalizeMasks([box(-5, -5, 10, 10), box(95.2, 95.2, 20, 20), box(200, 200, 5, 5)], 100, 100);
  assert.deepEqual(r, [box(0, 0, 5, 5), box(95, 95, 5, 5)]);
});

test('maskedArea counts overlapping rects once', () => {
  assert.equal(maskedArea([box(0, 0, 10, 10), box(5, 5, 10, 10)], 100, 100), 175);
});

test('identical images differ by 0 %', () => {
  const a = solid(50, 50, [200, 200, 200]);
  assert.equal(diffImages(a, a).pct, 0);
});

test('diff percentage = different pixels / total pixels', () => {
  const a = solid(10, 10, [255, 255, 255]);
  const b = solid(10, 10, [255, 255, 255], [box(0, 0, 10, 2)]); // 20 black pixels
  const r = diffImages(a, b);
  assert.equal(r.diffPixels, 20);
  assert.equal(r.pct, 20);
});

test('masking removes the region from both the diff and the denominator', () => {
  const a = solid(10, 10, [255, 255, 255]);
  const b = solid(10, 10, [255, 255, 255], [box(0, 0, 10, 2)]);
  assert.equal(diffImages(a, b, { masks: [box(0, 0, 10, 2)] }).pct, 0);
  const partial = diffImages(a, b, { masks: [box(0, 0, 10, 1)] }); // 10 differing of 90
  assert.ok(Math.abs(partial.pct - (10 / 90) * 100) < 1e-9);
});

test('size mismatch is a hard failure', () => {
  const r = diffImages(solid(10, 10, [0, 0, 0]), solid(10, 11, [0, 0, 0]));
  assert.equal(r.sizeMismatch, true);
  assert.equal(r.pct, 100);
});

test('evaluate applies 3 % masked / 8 % unmasked / box thresholds', () => {
  const okBox = [{ ok: true }];
  assert.equal(evaluate({ boxes: okBox, masked: { pct: 3 }, unmasked: { pct: 8 } }).ok, true);
  assert.equal(evaluate({ boxes: okBox, masked: { pct: 3.01 }, unmasked: { pct: 1 } }).ok, false);
  assert.equal(evaluate({ boxes: okBox, masked: { pct: 1 }, unmasked: { pct: 8.01 } }).ok, false);
  assert.equal(evaluate({ boxes: [{ ok: false }], masked: { pct: 0 }, unmasked: { pct: 0 } }).ok, false);
  assert.deepEqual(DEFAULT_THRESHOLDS.boxTolerancePx, 4);
});

test('route map: 19 numbered routes (15, 16 and 22 retired 2026-12-17), unique ids, hash and path agree', () => {
  assert.equal(ROUTES.filter((r) => /^\d\d$/.test(r.id)).length, 19);
  assert.equal(new Set(ROUTES.map((r) => r.id)).size, ROUTES.length);
  for (const r of ROUTES) assert.equal(r.mockup, '#' + r.app, r.id);
});

test('routeUrl builds mockup hash urls and app history urls with the query', () => {
  const r = { id: 't', name: 't', mockup: '#/trends/site-voltage?from=1&to=2', app: '/trends/site-voltage?from=1&to=2' };
  assert.match(routeUrl(r, 'http://x:1/', 'mockup'), /^http:\/\/x:1\/index\.html#\/trends\/site-voltage\?from=/);
  assert.match(routeUrl(r, 'http://x:1', 'app', 'fixture=mockup'), /^http:\/\/x:1\/trends\/site-voltage\?from=\d+&to=\d+&fixture=mockup$/);
  assert.equal(routeUrl(selectRoutes(['01'])[0], 'http://x:1', 'app', 'fixture=mockup'), 'http://x:1/dashboards/plant-energy/summary?fixture=mockup');
  assert.throws(() => selectRoutes(['nope']));
  assert.throws(() => selectRoutes(['15']));
  assert.deepEqual(parseSize('1366x768'), { width: 1366, height: 768 });
});

import { maskShare, REQUIRED_SPECS } from '../lib/compare.mjs';
import { boxLine, buildHtml, buildMarkdown } from '../lib/report.mjs';

test('boxDelta is edge movement: a right/bottom-edge shift counts', () => {
  assert.equal(boxDelta(box(0, 0, 100, 40), box(0, 0, 100, 40)), 0);
  assert.equal(boxDelta(box(0, 0, 100, 40), box(3, 0, 100, 40)), 3);
  assert.equal(boxDelta(box(10, 10, 100, 40), box(14, 10, 96, 40)), 4); // left +4, right unchanged
  assert.equal(boxDelta(box(0, 0, 100, 40), box(0, 0, 100, 47)), 7); // bottom +7
  assert.equal(boxDelta(box(0, 0, 100, 40), box(5, 0, 100, 40)), 5); // both left and right move 5
});

test('compareBoxes walks the union of keys (app-only specs fail)', () => {
  const r = compareBoxes({ topbar: [box(0, 0, 1, 1)] }, { topbar: [box(0, 0, 1, 1)], toast: [box(0, 0, 1, 1)] });
  const bad = r.filter((x) => !x.ok);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].name, 'toast');
  assert.match(bad[0].reason, /count mismatch: mockup 0, app 1/);
});

test('required specs with no mockup boxes fail even when the app also has none', () => {
  for (const name of REQUIRED_SPECS) {
    const r = compareBoxes({ [name]: [] }, { [name]: [] });
    assert.equal(r.filter((x) => !x.ok).length, 1, name);
    assert.match(r[0].reason, /required element missing/);
  }
  assert.equal(compareBoxes({ gadget: [] }, { gadget: [] }).filter((x) => !x.ok).length, 0);
});

test('maskShare is a percentage of the page', () => {
  assert.equal(maskShare([box(0, 0, 50, 100)], 100, 100), 50);
  assert.equal(maskShare([], 100, 100), 0);
});

const okBoxes = [{ ok: true }];
const px = { pct: 0 };

test('evaluate fails when the masked share exceeds the cap', () => {
  const v = evaluate({ boxes: okBoxes, masked: px, unmasked: px, maskShares: { mockup: 41, app: 41 } });
  assert.equal(v.ok, false);
  assert.match(v.maskReasons[0], /above 40/);
  assert.equal(evaluate({ boxes: okBoxes, masked: px, unmasked: px, maskShares: { mockup: 40, app: 40 } }).ok, true);
});

test('evaluate fails when mockup and app masked shares differ by more than 5 points', () => {
  assert.equal(evaluate({ boxes: okBoxes, masked: px, unmasked: px, maskShares: { mockup: 10, app: 15 } }).ok, true);
  const v = evaluate({ boxes: okBoxes, masked: px, unmasked: px, maskShares: { mockup: 10, app: 15.5 } });
  assert.equal(v.ok, false);
  assert.match(v.maskReasons[0], /differs/);
});

test('report handles count-mismatch rows without a delta', () => {
  const boxes = [{ name: 'tabs', index: -1, ok: false, reason: 'count mismatch: mockup 7, app 0' }, { name: 'gadget', index: 0, ok: false, delta: 6.25, mockup: box(0, 0, 1, 1), app: box(0, 0, 1, 1) }];
  assert.equal(boxLine(boxes[0]), 'tabs: count mismatch: mockup 7, app 0');
  assert.equal(boxLine({ name: 'x', index: 0, ok: false }), 'x: no comparison');
  const verdict = evaluate({ boxes, masked: px, unmasked: px, maskShares: { mockup: 1, app: 1 } });
  const results = [{ id: '01', name: 'a', size: '1x1', verdict, boxes, masked: px, unmasked: px, maskShares: { mockup: 1, app: 1 }, files: null }];
  const args = { meta: { when: 'w', mockupLabel: 'm', appLabel: 'a', clock: 'c' }, results, thresholds: DEFAULT_THRESHOLDS };
  assert.match(buildMarkdown(args), /tabs: count mismatch/);
  assert.match(buildMarkdown(args), /max edge delta 6\.2 px|max edge delta 6\.3 px/);
  assert.match(buildHtml(args), /count mismatch/);
});

test('route map: maskCap only on chart-dominant routes and above the 40 % default', () => {
  const capped = ROUTES.filter((r) => r.maskCap);
  assert.ok(capped.length > 0);
  for (const r of capped) assert.ok(r.maskCap > DEFAULT_THRESHOLDS.maxMaskedSharePct && r.maskCap <= 80, r.id);
  assert.equal(evaluate({ boxes: [], masked: { pct: 0 }, unmasked: { pct: 0 }, maskShares: { mockup: 70, app: 70 } }, { ...DEFAULT_THRESHOLDS, maxMaskedSharePct: 75 }).ok, true);
});

test('required list can drop library for tabs without one (setup)', () => {
  const m = { topbar: [box(0, 0, 1, 1)], tabs: [box(0, 0, 1, 1)], library: [], content: [box(0, 0, 1, 1)] };
  const req = REQUIRED_SPECS.filter((n) => n !== 'library');
  assert.equal(compareBoxes(m, m, 4, req).filter((x) => !x.ok).length, 0);
  assert.equal(compareBoxes(m, m).filter((x) => !x.ok).length, 1);
  assert.equal(ROUTES.find((r) => r.id === '20').noLibrary, true);
});
