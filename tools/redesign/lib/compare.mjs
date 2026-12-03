// Pure comparison math for the fidelity harness. No browser, no filesystem.
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

export const DEFAULT_THRESHOLDS = {
  boxTolerancePx: 4,
  maskedMaxPct: 3,
  unmaskedMaxPct: 8,
  pixelmatchThreshold: 0.1,
};

/** @typedef {{x:number,y:number,width:number,height:number}} Box */

/** Largest absolute difference between the four edges' coordinates (x, y, width, height). */
export function boxDelta(a, b) {
  return Math.max(
    Math.abs(a.x - b.x),
    Math.abs(a.y - b.y),
    Math.abs(a.width - b.width),
    Math.abs(a.height - b.height),
  );
}

/**
 * Compare named element boxes. `mockup` and `app` map spec name -> Box[] (document order).
 * Elements are paired by index. Missing elements and count mismatches fail.
 */
export function compareBoxes(mockup, app, tolerancePx = DEFAULT_THRESHOLDS.boxTolerancePx) {
  const results = [];
  for (const name of Object.keys(mockup)) {
    const m = mockup[name] ?? [];
    const a = app[name] ?? [];
    const countOk = m.length === a.length;
    if (!countOk) {
      results.push({ name, index: -1, ok: false, reason: `count mismatch: mockup ${m.length}, app ${a.length}` });
    }
    const n = Math.min(m.length, a.length);
    for (let i = 0; i < n; i++) {
      const delta = boxDelta(m[i], a[i]);
      results.push({ name, index: i, ok: delta <= tolerancePx, delta, mockup: m[i], app: a[i] });
    }
  }
  return results;
}

/** Union of rect lists, clamped to the image and rounded outward. */
export function normalizeMasks(rects, width, height) {
  const out = [];
  for (const r of rects) {
    const x0 = Math.max(0, Math.floor(r.x));
    const y0 = Math.max(0, Math.floor(r.y));
    const x1 = Math.min(width, Math.ceil(r.x + r.width));
    const y1 = Math.min(height, Math.ceil(r.y + r.height));
    if (x1 > x0 && y1 > y0) out.push({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
  }
  return out;
}

/** Fill rects with solid magenta in place (RGBA). */
export function paintMasks(png, rects) {
  const masks = normalizeMasks(rects, png.width, png.height);
  for (const r of masks) {
    for (let y = r.y; y < r.y + r.height; y++) {
      for (let x = r.x; x < r.x + r.width; x++) {
        const i = (y * png.width + x) * 4;
        png.data[i] = 255;
        png.data[i + 1] = 0;
        png.data[i + 2] = 255;
        png.data[i + 3] = 255;
      }
    }
  }
  return png;
}

/** Number of pixels covered by the union of the (already normalised) rects. */
export function maskedArea(rects, width, height) {
  const masks = normalizeMasks(rects, width, height);
  const covered = new Uint8Array(width * height);
  let n = 0;
  for (const r of masks) {
    for (let y = r.y; y < r.y + r.height; y++) {
      for (let x = r.x; x < r.x + r.width; x++) {
        const i = y * width + x;
        if (!covered[i]) {
          covered[i] = 1;
          n++;
        }
      }
    }
  }
  return n;
}

/**
 * pixelmatch two PNG buffers. Different sizes are a hard failure (pct 100).
 * `masks` are painted over both images first, and masked pixels are excluded from the denominator.
 * @returns {{pct:number, diffPixels:number, totalPixels:number, sizeMismatch:boolean, diffPng:Buffer|null}}
 */
export function diffImages(bufA, bufB, { masks = [], threshold = DEFAULT_THRESHOLDS.pixelmatchThreshold } = {}) {
  const a = PNG.sync.read(bufA);
  const b = PNG.sync.read(bufB);
  if (a.width !== b.width || a.height !== b.height) {
    return { pct: 100, diffPixels: a.width * a.height, totalPixels: a.width * a.height, sizeMismatch: true, diffPng: null };
  }
  paintMasks(a, masks);
  paintMasks(b, masks);
  const diff = new PNG({ width: a.width, height: a.height });
  const diffPixels = pixelmatch(a.data, b.data, diff.data, a.width, a.height, { threshold });
  const total = a.width * a.height - maskedArea(masks, a.width, a.height);
  const pct = total > 0 ? (diffPixels / total) * 100 : 0;
  return { pct, diffPixels, totalPixels: total, sizeMismatch: false, diffPng: PNG.sync.write(diff) };
}

/** Verdict for one route at one size. */
export function evaluate({ boxes, masked, unmasked }, thresholds = DEFAULT_THRESHOLDS) {
  const boxFailures = boxes.filter((b) => !b.ok);
  const maskedOk = masked.pct <= thresholds.maskedMaxPct;
  const unmaskedOk = unmasked.pct <= thresholds.unmaskedMaxPct;
  return {
    ok: boxFailures.length === 0 && maskedOk && unmaskedOk,
    boxFailures: boxFailures.length,
    maskedOk,
    unmaskedOk,
  };
}
