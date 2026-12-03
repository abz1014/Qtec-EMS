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
  assert.equal(boxDelta(box(0, 0, 100, 40), box(3, -2, 104, 40)), 4);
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

test('route map: 22 numbered routes, unique ids, hash and path agree', () => {
  assert.equal(ROUTES.filter((r) => /^\d\d$/.test(r.id)).length, 22);
  assert.equal(new Set(ROUTES.map((r) => r.id)).size, ROUTES.length);
  for (const r of ROUTES) assert.equal(r.mockup, '#' + r.app, r.id);
});

test('routeUrl builds mockup hash urls and app history urls with the query', () => {
  const r = selectRoutes(['22'])[0];
  assert.match(routeUrl(r, 'http://x:1/', 'mockup'), /^http:\/\/x:1\/index\.html#\/trends\/site-voltage\?from=/);
  assert.match(routeUrl(r, 'http://x:1', 'app', 'fixture=mockup'), /^http:\/\/x:1\/trends\/site-voltage\?from=\d+&to=\d+&fixture=mockup$/);
  assert.equal(routeUrl(selectRoutes(['01'])[0], 'http://x:1', 'app', 'fixture=mockup'), 'http://x:1/dashboards/plant-energy/summary?fixture=mockup');
  assert.throws(() => selectRoutes(['nope']));
  assert.deepEqual(parseSize('1366x768'), { width: 1366, height: 768 });
});
