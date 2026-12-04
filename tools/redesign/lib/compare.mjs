// Pure comparison math for the fidelity harness. No browser, no filesystem.
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

export const DEFAULT_THRESHOLDS = {
  boxTolerancePx: 4,
  maskedMaxPct: 3,
  unmaskedMaxPct: 8,
  pixelmatchThreshold: 0.1,
  maxMaskedSharePct: 40,
  maxMaskShareDiffPct: 5,
};

/** @typedef {{x:number,y:number,width:number,height:number}} Box */

/** Edge movement: max of |dLeft|, |dTop|, |dRight|, |dBottom|. */
export function boxDelta(a, b) {
  return Math.max(
    Math.abs(a.x - b.x),
    Math.abs(a.y - b.y),
    Math.abs(a.x + a.width - (b.x + b.width)),
    Math.abs(a.y + a.height - (b.y + b.height)),
  );
}

/** Specs that must exist in the mockup for a capture to be meaningful. */
export const REQUIRED_SPECS = ['topbar', 'tabs', 'library', 'content'];

/**
 * Compare named element boxes. `mockup` and `app` map spec name -> Box[] (document order).
 * Walks the union of keys. Elements are paired by index. A required spec with no mockup boxes,
 * a missing spec and a count mismatch all fail.
 */
export function compareBoxes(mockup, app, tolerancePx = DEFAULT_THRESHOLDS.boxTolerancePx, required = REQUIRED_SPECS) {
  const results = [];
  const names = [...new Set([...Object.keys(mockup), ...Object.keys(app)])];
  for (const name of names) {
    const m = mockup[name] ?? [];
    const a = app[name] ?? [];
    if (required.includes(name) && m.length === 0) {
      results.push({ name, index: -1, ok: false, reason: 'required element missing in mockup capture' });
    }
    if (m.length !== a.length) {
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

/** Share of the page covered by the mask union, in percent. */
export function maskShare(rects, width, height) {
  return (maskedArea(rects, width, height) / (width * height)) * 100;
}

/** Verdict for one route at one size. `maskShares` = { mockup, app } in percent. */
export function evaluate({ boxes, masked, unmasked, maskShares }, thresholds = DEFAULT_THRESHOLDS) {
  const boxFailures = boxes.filter((b) => !b.ok && !b.waived);
  const maskedOk = masked.pct <= thresholds.maskedMaxPct;
  const unmaskedOk = unmasked.pct <= thresholds.unmaskedMaxPct;
  let maskOk = true;
  const maskReasons = [];
  if (maskShares) {
    const { mockup, app } = maskShares;
    if (Math.max(mockup, app) > thresholds.maxMaskedSharePct) {
      maskOk = false;
      maskReasons.push(`masked share above ${thresholds.maxMaskedSharePct} % (mockup ${mockup.toFixed(1)} %, app ${app.toFixed(1)} %)`);
    }
    if (Math.abs(mockup - app) > thresholds.maxMaskShareDiffPct) {
      maskOk = false;
      maskReasons.push(`masked share differs by more than ${thresholds.maxMaskShareDiffPct} points (mockup ${mockup.toFixed(1)} %, app ${app.toFixed(1)} %)`);
    }
  }
  return {
    ok: boxFailures.length === 0 && maskedOk && unmaskedOk && maskOk,
    boxFailures: boxFailures.length,
    maskedOk,
    unmaskedOk,
    maskOk,
    maskReasons,
  };
}
