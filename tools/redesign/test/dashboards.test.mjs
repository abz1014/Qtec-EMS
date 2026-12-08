import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildDashboards, drift, TYPE_BY_TITLE } from '../extract-dashboards.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extract-dashboards.mjs');

/** Mockup grids (`EMS.grid(el, {cols, rows, cells})`), written out by hand from js/views/dash-*.js. */
const GRIDS = {
  'plant-energy__summary': { cols: 3, rows: 2, cells: [1, 1, 1, 1, 2] },
  'plant-energy__annual': { cols: 1, rows: 3, minRow: 230, gap: 8, cells: [1, 1, 1] },
  'plant-energy__last30': { cols: 1, rows: 3, minRow: 230, gap: 8, cells: [1, 1, 1] },
  'plant-energy__cost': { cols: 2, rows: 2, minRow: 260, gap: 8, cells: [1, 1, 1, 1] },
  'plant-energy__ranking': { cols: 1, rows: 2, gap: 8, cells: [1, 1] },
  'plant-energy__heatmaps': { cols: 4, rows: 2, gap: 8, cells: [2, 2, 4] },
  'plant-energy__sankey': { cols: 1, rows: 1, cells: [1] },
  'plant-energy__status': { cols: 1, rows: 1, cells: [1] },
  operations__live: { cols: 1, rows: 5, minRow: 120, gap: 8, cells: [1, 1], heights: [2, 3] },
  operations__pq: { cols: 6, rows: 2, gap: 8, cells: [2, 2, 2, 4, 2] },
  operations__balance: { cols: 1, rows: 2, gap: 8, cells: [1, 1] },
  operations__health: { cols: 5, rows: 1, gap: 8, cells: [2, 3] },
};

test('the generated files match the committed ones (no drift from the mockup snapshot)', async () => {
  const { files } = await buildDashboards();
  assert.deepEqual(await drift(files), []);
});

test('--check exits 0 on the committed files', () => {
  const r = spawnSync(process.execPath, [script, '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('12 dashboards: 8 Plant Energy then 4 Operations, mockup order', async () => {
  const { manifest } = await buildDashboards();
  assert.deepEqual(manifest.folders.map((f) => [f.name, f.items.length]), [['1 - Plant Energy', 8], ['2 - Operations', 4]]);
  assert.deepEqual(
    manifest.folders.flatMap((f) => f.items.map((i) => i.file.replace('.json', ''))),
    Object.keys(GRIDS),
  );
});

test('every dashboard grid and cell span equals the mockup', async () => {
  const { dashboards } = await buildDashboards();
  for (const d of dashboards) {
    const want = GRIDS[d.file.replace('.json', '')];
    assert.ok(want, d.file);
    const { cols, rows, minRow, gap } = d.doc.layout;
    assert.deepEqual({ cols, rows, minRow, gap }, { cols: want.cols, rows: want.rows, minRow: want.minRow, gap: want.gap }, d.file);
    assert.deepEqual(d.doc.gadgets.map((g) => g.cell.w), want.cells, d.file);
    if (want.heights) assert.deepEqual(d.doc.gadgets.map((g) => g.cell.h), want.heights, d.file);
  }
});

test('every gadget has a mapped type, a period inside its own list, and no dashboard repeats a gadget id', async () => {
  const { dashboards } = await buildDashboards();
  for (const d of dashboards) {
    const ids = d.doc.gadgets.map((g) => g.id);
    assert.equal(new Set(ids).size, ids.length, d.file);
    for (const g of d.doc.gadgets) {
      assert.ok(g.type, `${d.file} ${g.title}`);
      if (g.periods) assert.ok(g.periods.includes(g.period), `${d.file} ${g.title}: period ${g.period}`);
    }
  }
  assert.ok(Object.keys(TYPE_BY_TITLE).length > 20);
});

test('periods, badges and subtitles are copied from the mockup', async () => {
  const { dashboards } = await buildDashboards();
  const byFile = Object.fromEntries(dashboards.map((d) => [d.file.replace('.json', ''), d.doc]));
  const summary = byFile['plant-energy__summary'].gadgets;
  assert.deepEqual(summary[1].periods, ['this_week_over_last', 'last_12m_over_prev', 'last_7d', 'last_30d', 'this_month']);
  assert.equal(summary[2].badge, undefined); // the cost gadget draws its own badge while the tariff is unset
  assert.equal(summary[3].badge, undefined); // weather is live (DEV-008): no Preview badge
  assert.equal(summary[3].periods, undefined);
  assert.equal(byFile['operations__live'].gadgets[0].subtitle, 'Live, refreshed every 5 s - {range} (Pakistan Time)');
  assert.equal(byFile['plant-energy__status'].gadgets[0].period, 'today');
  // DEV-036: the THD gadget is titled "THD" with no Preview badge; its body shows "Not measured" per meter
  assert.equal(byFile['operations__pq'].gadgets[4].badge, undefined);
  assert.equal(byFile['operations__pq'].gadgets[4].title, 'THD');
});

test('kvarh and communication variants carry their options (SD1 follow-up)', async () => {
  const { dashboards } = await buildDashboards();
  const gadgets = dashboards.flatMap((d) => d.doc.gadgets);
  const kvarh = gadgets.filter((g) => g.title === 'Total Reactive Energy (kvarh)');
  assert.equal(kvarh.length, 1);
  assert.deepEqual(kvarh[0].options, { quantity: 'kvarh' });
  const comm = gadgets.filter((g) => g.title === 'Communication Events');
  assert.equal(comm.length, 1);
  assert.deepEqual(comm[0].options, { scope: 'comm' });
  assert.equal(gadgets.filter((g) => g.type === 'period_compare' && g.options.quantity).length, 1);
});

test('the web mock fixture copy is written and drift-checked', async () => {
  const { files } = await buildDashboards();
  const { WEB_FIXTURE_DIR } = await import('../extract-dashboards.mjs');
  assert.deepEqual(await drift(files, WEB_FIXTURE_DIR), []);
});

test('cost gadgets carry no doc badge; heat maps carry their view', async () => {
  const { dashboards } = await buildDashboards();
  const gadgets = dashboards.flatMap((d) => d.doc.gadgets);
  for (const g of gadgets.filter((x) => x.type === 'cost_total' || x.type === 'cost_breakdown'))
    assert.equal(g.badge, undefined, g.title);
  const heat = gadgets.filter((g) => g.type === 'heatmap').map((g) => g.options.view);
  assert.deepEqual(heat, ['energy', 'peak', 'by_area']);
});
