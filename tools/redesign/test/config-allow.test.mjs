import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { PNG } from 'pngjs';
import { loadRouteConfigs, resolveConfig } from '../lib/config.mjs';
import { allowedThresholds, applyAllow, normalizeRowId, parseDeviations, validateAllow } from '../lib/deviations.mjs';
import { judge } from '../lib/run.mjs';
import { BOX_SPECS, ROUTES } from '../lib/routes.mjs';
import { DEFAULT_THRESHOLDS } from '../lib/compare.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const MD = `| Id | Screen |\n|---|---|\n| DEV-000 | _template_ | a | b | c | d | Proposed |
| DEV-001 | Library | a | b | c | none | Match |
| DEV-002 | Cost | a | b | c | none | Match; real data once tariff set |
| DEV-003 | Kiosk | a | b | c | none | Approved |
| DEV-004 | Routes | a | b | c | none | Record only |
| DEV-005 | Week | a | b | c | none | Pending owner sign-off |
| DEV-006 | Old | a | b | c | none | Closed |
`;
const deviations = parseDeviations(MD);

const solid = (w, h, rgb, paint = []) => {
  const p = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h; i++) [p.data[i * 4], p.data[i * 4 + 1], p.data[i * 4 + 2], p.data[i * 4 + 3]] = [...rgb, 255];
  for (let y = 0; y < paint.length; y++) for (let x = 0; x < w; x++) if (paint[y]) [p.data[(y * w + x) * 4], p.data[(y * w + x) * 4 + 1], p.data[(y * w + x) * 4 + 2]] = [0, 0, 0];
  return PNG.sync.write(p);
};
const box = (x, y, width, height) => ({ x, y, width, height });
const baseBoxes = () => ({ topbar: [box(0, 0, 100, 40)], tabs: [box(0, 0, 10, 40), box(10, 0, 10, 40)], library: [box(0, 40, 30, 60)], content: [box(30, 40, 70, 60)] });
const job = (extra = {}) => ({ id: 'j', name: 'n', route: { id: '19', name: 'whats-new' }, boxSpecs: BOX_SPECS, allow: [], limits: {}, ...extra });
// 100x100 page; `rows` black rows in the app image = rows x 1 % difference
const shots = (appRows, appBoxes = baseBoxes()) => ({
  m: { png: solid(100, 100, [255, 255, 255]), boxes: baseBoxes(), chartRects: [], volatileRects: [] },
  a: { png: solid(100, 100, [255, 255, 255], Array.from({ length: appRows }, () => true)), boxes: appBoxes, chartRects: [], volatileRects: [] },
});

test('deviation register parsing: ids, decisions, waiving rule', () => {
  assert.equal(deviations.size, 7);
  for (const id of ['DEV-001', 'DEV-002', 'DEV-003', 'DEV-004']) assert.equal(deviations.get(id).waives, true, id);
  for (const id of ['DEV-000', 'DEV-005', 'DEV-006']) assert.equal(deviations.get(id).waives, false, id);
  assert.equal(normalizeRowId(16), 'DEV-016');
  assert.equal(normalizeRowId('dev-7'), 'DEV-007');
  assert.equal(normalizeRowId('x'), null);
});

test('the real register parses and DEV-001..021 are all present', async () => {
  const real = parseDeviations(await readFile(path.join(repo, 'docs', 'redesign', 'deviations.md'), 'utf8'));
  for (let i = 1; i <= 21; i++) assert.ok(real.has(`DEV-${String(i).padStart(3, '0')}`), `DEV-${i}`);
  assert.equal(real.get('DEV-000').waives, false);
  for (const id of ['DEV-017', 'DEV-018', 'DEV-019', 'DEV-020', 'DEV-021']) assert.equal(real.get(id).waives, true, `${id} is Approved`);
});

test('validateAllow: unapproved, unknown and malformed rows fail with a clear message', () => {
  const ok = { row: 'DEV-001', box: 'tabs#1', note: 'x' };
  assert.deepEqual(validateAllow([ok], deviations), []);
  assert.match(validateAllow([{ ...ok, row: 'DEV-005' }], deviations)[0], /Pending owner sign-off.*only Approved, Match or Record only/);
  assert.match(validateAllow([{ ...ok, row: 'DEV-006' }], deviations)[0], /Closed/);
  assert.match(validateAllow([{ ...ok, row: 'DEV-099' }], deviations)[0], /does not exist/);
  assert.match(validateAllow([{ ...ok, row: 'nope' }], deviations)[0], /must be a deviation id/);
  assert.match(validateAllow([{ row: 'DEV-001', box: 'tabs' }], deviations)[0], /"note"/);
  assert.match(validateAllow([{ row: 'DEV-001', note: 'x' }], deviations)[0], /waives nothing/);
});

test('negative: a 10 % pixel difference fails', () => {
  const r = judge({ ...shots(10), job: job(), deviations });
  assert.equal(r.verdict.ok, false);
  assert.equal(r.verdict.maskedOk, false);
  assert.equal(Math.round(r.masked.pct), 10);
});

test('negative: an allowlist entry naming an unapproved row fails the run before anything is compared', () => {
  const j = job({ allow: [{ row: 'DEV-005', maxMaskedPct: 12, maxUnmaskedPct: 12, note: 'week range' }] });
  assert.throws(() => judge({ ...shots(10), job: j, deviations }), /DEV-005.*Pending owner sign-off/s);
});

test('an allowlist entry for an approved row raises the pixel limit, and only that much', () => {
  const j = job({ allow: [{ row: 'DEV-001', maxMaskedPct: 12, maxUnmaskedPct: 12, note: 'x' }] });
  const r = judge({ ...shots(10), job: j, deviations });
  assert.equal(r.verdict.ok, true);
  assert.deepEqual(r.waived.map((w) => w.row), ['DEV-001']);
  assert.equal(judge({ ...shots(15), job: j, deviations }).verdict.ok, false);
});

test('a box allowance waives exactly the named box and reports stale entries', () => {
  const moved = baseBoxes();
  moved.tabs = [box(0, 0, 10, 40), box(30, 0, 10, 40)]; // tab 1 moved 20 px
  const none = judge({ ...shots(0, moved), job: job(), deviations });
  assert.equal(none.verdict.ok, false);
  const waivedOne = judge({ ...shots(0, moved), job: job({ allow: [{ row: 'DEV-003', box: 'tabs#1', note: 'x' }] }), deviations });
  assert.equal(waivedOne.verdict.ok, true);
  assert.equal(waivedOne.boxes.find((b) => b.name === 'tabs' && b.index === 1).waived, 'DEV-003');
  const wrongIndex = judge({ ...shots(0, moved), job: job({ allow: [{ row: 'DEV-003', box: 'tabs#0', note: 'x' }] }), deviations });
  assert.equal(wrongIndex.verdict.ok, false);
  assert.equal(wrongIndex.unusedAllow.length, 1);
  const { boxes } = applyAllow([{ name: 'tabs', index: -1, ok: false, reason: 'count mismatch' }], [{ row: 1, box: 'tabs' }]);
  assert.equal(boxes[0].waived, 'DEV-001');
});

test('limits can only tighten: 3 % is not loosened by a config and a stricter value fails earlier', () => {
  const tight = job({ limits: { maskedMaxPct: 1, unmaskedMaxPct: 1 } });
  assert.equal(judge({ ...shots(2), job: tight, deviations }).verdict.ok, false);
  const loose = job({ limits: { maskedMaxPct: 50, unmaskedMaxPct: 50 } });
  assert.equal(judge({ ...shots(5), job: loose, deviations }).verdict.maskedOk, false); // 5 % > the 3 % default: limits never loosen
});

test('allowedThresholds never lowers a limit', () => {
  const t = allowedThresholds(DEFAULT_THRESHOLDS, [{ row: 1, maxMaskedPct: 1 }]);
  assert.equal(t.maskedMaxPct, DEFAULT_THRESHOLDS.maskedMaxPct);
});

test('resolveConfig: ref, app override, defaults, box subset and errors', () => {
  const j = resolveConfig('kit-01', { ref: '01', app: '/__fidelity/kit-01', mask: ['.g-body'], maskCap: 70, allow: [{ row: 'DEV-001', maskCap: true, note: 'x' }] });
  assert.equal(j.route.app, '/__fidelity/kit-01');
  assert.equal(j.route.mockup, ROUTES[0].mockup);
  assert.equal(j.route.maskCap, 70);
  assert.equal(j.query, 'fixture=mockup&ui=v2');
  assert.equal(j.sizes.length, 2);
  assert.deepEqual(resolveConfig('x', { ref: '19', boxes: ['topbar'] }).boxSpecs.map((s) => s.name), ['topbar']);
  assert.throws(() => resolveConfig('x', { ref: '99' }), /not a route id/);
  assert.throws(() => resolveConfig('x', { ref: '19', boxes: ['nope'], extra: 1 }), /unknown key.*unknown box/);
  assert.throws(() => resolveConfig('x', { ref: '19', app: 'bad' }), /start(ing)? with \//);
  assert.throws(() => resolveConfig('x', { ref: '19', limits: { maskedMaxPct: -1 } }), /limits/);
});

test('hardening: unknown allow key, pixel ceiling, maskCap without a row, bad shapes', () => {
  const ok = { row: 'DEV-001', box: 'tabs#1', note: 'x' };
  assert.match(validateAllow([{ ...ok, maxMaskedpct: 5 }], deviations)[0], /unknown key "maxMaskedpct"/);
  assert.match(validateAllow([{ row: 'DEV-001', maxMaskedPct: 25, note: 'x' }], deviations)[0], /hard ceiling/);
  assert.deepEqual(validateAllow([{ row: 'DEV-001', maxMaskedPct: 20, maxUnmaskedPct: 20, note: 'x' }], deviations), []);
  assert.match(validateAllow([{ row: 'DEV-001', maskCap: 70, note: 'x' }], deviations)[0], /"maskCap" must be true/);
  assert.match(validateAllow('x', deviations)[0], /must be an array/);
  assert.match(validateAllow([{ row: 'DEV-001', box: 3, note: 'x' }], deviations)[0], /"box" must be a non-empty string/);
  assert.throws(() => resolveConfig('x', { ref: '19', maskCap: 70 }), /maskCap.*needs an allow entry/);
  assert.throws(() => resolveConfig('x', { ref: '19', maskCap: 70, allow: [{ row: 'DEV-001', box: 'tabs', note: 'x' }] }), /maskCap.*needs an allow entry/);
  assert.throws(() => resolveConfig('x', { ref: '19', sizes: '1920x1080' }), /"sizes" must be a non-empty array/);
  assert.throws(() => resolveConfig('x', { ref: '19', sizes: [1920] }), /"sizes" must be a non-empty array/);
  assert.throws(() => resolveConfig('x', { ref: '19', mask: '.a' }), /"mask" must be an array/);
  assert.throws(() => resolveConfig('x', { ref: '19', steps: [{ tap: 'a' }] }), /"steps" must be an array/);
  assert.throws(() => resolveConfig('x', { ref: '19', steps: 'click' }), /"steps" must be an array/);
  assert.throws(() => resolveConfig('x', { ref: '19', clip: 3 }), /"clip" must be/);
  assert.throws(() => resolveConfig('x', { ref: '19', allow: {} }), /"allow" must be an array/);
});

test('a Pending row waives nothing: box, pixel limit and maskCap entries all fail', () => {
  for (const entry of [{ box: 'tabs' }, { maxMaskedPct: 10 }, { maskCap: true }]) {
    assert.match(validateAllow([{ row: 'DEV-005', note: 'x', ...entry }], deviations)[0], /Pending owner sign-off/);
  }
  const j = job({ allow: [{ row: 'DEV-005', maxMaskedPct: 12, maxUnmaskedPct: 12, note: 'x' }] });
  assert.throws(() => judge({ ...shots(10), job: j, deviations }), /Pending/);
  const mcap = job({ route: { id: '19', name: 'whats-new', maskCap: 70 }, allow: [{ row: 'DEV-005', maskCap: true, note: 'x' }] });
  assert.throws(() => judge({ ...shots(0), job: mcap, deviations }), /Pending/);
});

test('every committed route config file is valid and its allow rows are approved', async () => {
  const dir = path.join(repo, 'apps', 'web', 'e2e', 'fidelity', 'routes');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 1);
  const jobs = await loadRouteConfigs(dir);
  const real = parseDeviations(await readFile(path.join(repo, 'docs', 'redesign', 'deviations.md'), 'utf8'));
  for (const j of jobs) assert.deepEqual(validateAllow(j.allow, real, j.id), []);
});
