// One route x size check, shared by the CLI (fidelity.mjs) and the Playwright spec (apps/web/e2e/fidelity.spec.ts).
import { PNG } from 'pngjs';
import { capture } from './capture.mjs';
import { allowedThresholds, applyAllow, validateAllow } from './deviations.mjs';
import { compareBoxes, DEFAULT_THRESHOLDS, diffImages, evaluate, maskShare, REQUIRED_SPECS } from './compare.mjs';
import { routeUrl } from './routes.mjs';

export const sizeName = (s) => `${s.width}x${s.height}`;
/** File stem for a job at a size: `<id>-<route name>@<WxH>`. */
export const stemOf = (job, size) => `${job.id}-${job.name}@${sizeName(size)}`;

/**
 * Pure verdict for already-captured data (exported so the negative tests need no browser).
 * `shots` = { m, a } captures, `job` supplies boxSpecs / allow / route; `size` ("WIDTHxHEIGHT") picks the sized allowances.
 */
export function judge({ m, a, job, size, thresholds = DEFAULT_THRESHOLDS, deviations }) {
  if (job.allow?.length) {
    const problems = validateAllow(job.allow, deviations ?? new Map(), `route config ${job.id}`, job.sizes?.map(sizeName));
    if (problems.length) throw new Error(problems.join('\n'));
  }
  // `limits` in a config can only tighten the defaults; `allow` entries (approved deviation rows) can only loosen them.
  const tightened = { ...thresholds };
  for (const k of ['maskedMaxPct', 'unmaskedMaxPct']) if (typeof job.limits?.[k] === 'number') tightened[k] = Math.min(tightened[k], job.limits[k]);
  const limits = allowedThresholds(tightened, job.allow, size);
  const volatile = [...m.volatileRects, ...a.volatileRects];
  const masked = diffImages(m.png, a.png, { masks: [...volatile, ...m.chartRects, ...a.chartRects], threshold: limits.pixelmatchThreshold });
  const unmasked = diffImages(m.png, a.png, { masks: volatile, threshold: limits.pixelmatchThreshold });
  const measured = new Set(job.boxSpecs.map((s) => s.name));
  const required = REQUIRED_SPECS.filter((n) => measured.has(n) && !(job.route.noLibrary && n === 'library'));
  const raw = compareBoxes(m.boxes, a.boxes, limits.boxTolerancePx, required);
  const { boxes, unused } = applyAllow(raw, job.allow);
  const png = PNG.sync.read(m.png);
  const maskShares = {
    mockup: maskShare([...volatile, ...m.chartRects], png.width, png.height),
    app: maskShare([...volatile, ...a.chartRects], png.width, png.height),
  };
  const verdict = evaluate({ boxes, masked, unmasked, maskShares }, job.route.maskCap ? { ...limits, maxMaskedSharePct: job.route.maskCap } : limits);
  const waived = boxes.filter((b) => b.waived).map((b) => ({ row: b.waived, what: `${b.name}[${b.index}]` }));
  for (const e of job.allow ?? []) {
    if ((e.maxMaskedPct === undefined && e.maxUnmaskedPct === undefined) || (e.size !== undefined && e.size !== size)) continue;
    waived.push({ row: e.row, what: `pixel limits ${e.maxMaskedPct ?? '-'} / ${e.maxUnmaskedPct ?? '-'} %${e.size ? ` at ${e.size}` : ''}` });
  }
  if (job.route.maskCap && (job.allow ?? []).some((e) => e.maskCap === true)) waived.push({ row: job.allow.find((e) => e.maskCap === true).row, what: `mask share cap ${job.route.maskCap} %` });
  return { verdict, boxes, maskShares, masked, unmasked, waived, unusedAllow: unused };
}

/**
 * Capture mockup and app (or mockup twice with `app: null`, the self-test) and judge.
 * @returns {Promise<{result: object, pngs: {mockup: Buffer, app: Buffer, diff: Buffer|null}}>}
 */
export async function checkJob(browser, { job, size, mockupBase, app, clock, settleMs, fullPage = false, thresholds, deviations }) {
  const common = { size, steps: job.route.steps, clock, settleMs, fullPage, boxSpecs: job.boxSpecs, extraMask: job.mask, clip: job.clip };
  const mockupUrl = routeUrl(job.route, mockupBase, 'mockup');
  const m = await capture(browser, { ...common, kind: 'mockup', url: mockupUrl });
  const clipRect = m.clipRect;
  const a = app
    ? await capture(browser, { ...common, kind: 'app', url: routeUrl(job.route, app.base, 'app', app.query), clipRect })
    : await capture(browser, { ...common, kind: 'mockup', url: mockupUrl, clipRect });
  const j = judge({ m, a, job, size: sizeName(size), thresholds, deviations });
  const stem = stemOf(job, size);
  const kindDir = app ? 'app' : 'self';
  const files = { mockup: `mockup/${stem}.png`, app: `${kindDir}/${stem}.png`, diff: j.masked.diffPng ? `diff/${stem}.png` : null };
  return {
    result: {
      id: job.id,
      name: job.name,
      size: sizeName(size),
      verdict: j.verdict,
      boxes: j.boxes,
      maskShares: j.maskShares,
      masked: { pct: j.masked.pct, diffPixels: j.masked.diffPixels },
      unmasked: { pct: j.unmasked.pct, diffPixels: j.unmasked.diffPixels },
      waived: j.waived,
      unusedAllow: j.unusedAllow,
      files,
    },
    pngs: { mockup: m.png, app: a.png, diff: j.masked.diffPng },
  };
}
