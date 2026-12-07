#!/usr/bin/env node
// Generates the 12 system dashboards (8 Plant Energy + 4 Operations) as DashboardDoc JSON from the mockup snapshot.
//   node tools/redesign/extract-dashboards.mjs            write apps/api/src/library/system/dashboards/*.json
//   node tools/redesign/extract-dashboards.mjs --check    exit 1 when the files differ from the snapshot (drift)
// The view scripts (`js/views/dash-*.js`) run in a Node `vm` with a permissive EMS stub: `EMS.grid` and
// `EMS.gadget` record their arguments, everything else (data, charts, DOM helpers) is an inert stub. The
// snapshot is only read.
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SNAP = path.join(here, 'mockup-snapshot', 'js');
export const OUT_DIR = path.join(here, '..', '..', 'apps', 'api', 'src', 'library', 'system', 'dashboards');
/** Copy served by the web mock API (mock library lists the 12 system dashboards); drift-checked too. */
export const WEB_FIXTURE_DIR = path.join(here, '..', '..', 'apps', 'web', 'src', 'shared', 'api', 'mock', 'fixtures', 'system-dashboards');
export const OUT_DIRS = [OUT_DIR, WEB_FIXTURE_DIR];
export const MANIFEST_NAME = 'index.json';

/**
 * Gadget title -> GadgetType. Explicit on purpose: an unknown title stops the run so a new mockup gadget
 * cannot slip in without a decision. Titles reused by several gadgets with different charts are
 * disambiguated by `TYPE_BY_POSITION` below.
 */
export const TYPE_BY_TITLE = {
  'Green KPIs': 'carbon',
  'Energy Usage (kWh)': 'period_compare',
  'Energy Cost Breakdown': 'cost_breakdown',
  Weather: 'weather',
  'Recent Voltage Events': 'itic_scatter',
  'Total Active Energy (kWh)': 'period_compare',
  'Total Reactive Energy (kvarh)': 'period_compare',
  'Monthly Peak Demand (kW)': 'demand_mdi',
  'Daily Peak Demand (kW)': 'demand_mdi',
  'Daily Energy with Power Factor': 'energy_pf_combo',
  'Total Energy Cost': 'cost_total',
  'Energy Cost by Area': 'cost_total',
  'Area Energy Ranking': 'ranking',
  'Meter Energy Ranking by Day': 'ranking_by_day',
  'Plant Energy Flow': 'sankey',
  'Meter Status': 'device_status',
  'Site Now': 'kpi',
  '24 h Load Profile': 'line_profile',
  'Voltage Unbalance': 'quantity_trend',
  'Current Unbalance': 'quantity_trend',
  'Power Factor': 'quantity_trend',
  Frequency: 'quantity_trend',
  'THD (not measured)': 'quantity_trend',
  'Incomer vs Sum of Children': 'energy_balance',
  'Balance by Area': 'balance_by_area',
  'Data Health by Meter': 'fleet_health',
  'Communication Events': 'alarm_summary',
};

/** Type overrides where the title alone is not enough: `<dashboard id>#<gadget index>` -> type. */
export const TYPE_BY_POSITION = {};
/** The heat map view builds its titles from variables (three heat maps), so the gadget TYPE is matched by route; their options are keyed by the resulting titles (`OPTIONS_BY_TITLE`). */
const HEATMAP_ROUTE = 'plant-energy/heatmaps';

/** Per-gadget options by route and index (the chart variant the mockup draws). */
const OPTIONS_BY_POSITION = {
  'plant-energy/annual#1': {},
  'plant-energy/cost#0': { view: 'by_day_stacked' },
  'plant-energy/cost#1': { view: 'by_component' },
  'plant-energy/cost#2': { view: 'by_day_grouped' },
  'plant-energy/cost#3': { view: 'by_area' },
  'operations/pq#0': { quantity: 'v_unbalance' },
  'operations/pq#1': { quantity: 'i_unbalance' },
  'operations/pq#2': { quantity: 'pf' },
  'operations/pq#3': { quantity: 'freq' },
  'operations/pq#4': { quantity: 'thd' },
};

/**
 * Mockup badges dropped on purpose, by gadget type: weather is live (DEV-008), and the cost gadgets draw their own
 * "Preview - needs tariff setup" badge while the tariff is not configured.
 */
const NO_BADGE_TYPES = new Set(['weather', 'cost_total', 'cost_breakdown']);
// DEV-036 (owner approved 2026-12-07): the mockup's THD gadget is titled "THD (not measured)" with a Preview badge. Ours is
// titled "THD" with no badge; the body shows "Not measured" per meter that does not measure THD (DEV-018). The mockup title
// stays the key in TYPE_BY_TITLE; this map renames it in the extracted JSON.
const TITLE_OVERRIDES = { 'THD (not measured)': 'THD' };
const NO_BADGE_TITLES = new Set(['THD (not measured)']);

/** Options by gadget title where the title alone decides the variant (SD1 follow-ups). */
const OPTIONS_BY_TITLE = {
  'Total Reactive Energy (kvarh)': { quantity: 'kvarh' },
  'Communication Events': { scope: 'comm' },
  // The three heat maps (the view builds their titles from variables, so the type is matched by route).
  'Site Energy by Hour and Day': { view: 'energy' },
  'Peak Demand by Hour and Day': { view: 'peak' },
  'Energy by Area (hour x day)': { view: 'by_area' },
};

const VIEW_FILES = ['dash-summary.js', 'dash-energy.js', 'dash-plant.js', 'dash-ops.js'];
/** Dashboards the mockup registers that are not system documents (the sample "Copy of ..." row). */
const SKIP_ROUTES = new Set(['my/copy-summary']);

/** Placeholder period handed to function-valued subtitles; the tokens survive into the JSON. */
const SUBTITLE_PERIOD = { subtitle: '{range}', from: '{start}', to: '{end}' };

const GRID_SPANS = [3, 4, 5, 6, 12];

/** A permissive stand-in: any property is another stub, calling it returns a stub, it converts to 0 / ''. */
function inert() {
  const target = function () {};
  const p = new Proxy(target, {
    get: (_t, k) => {
      if (k === Symbol.toPrimitive) return (hint) => (hint === 'string' ? '' : 0);
      if (k === 'then') return undefined;
      if (k === 'length') return 0;
      if (k === Symbol.iterator) return function* () {};
      return p;
    },
    apply: () => p,
    construct: () => p,
    set: () => true,
  });
  return p;
}

function makeSandbox() {
  const grids = []; // every EMS.grid call
  const cellOf = new Map(); // cell stub -> { grid, index }
  const gadgets = []; // recorded gadget calls, in call order, with their cell
  const real = {
    grid: (_el, layout) => {
      const g = { layout: { ...layout, cells: undefined }, cells: [] };
      grids.push(g);
      return (layout.cells || []).map((spec, index) => {
        const cell = { __cell: index };
        const entry = { grid: g, index, spec: { ...spec } };
        cellOf.set(cell, entry);
        g.cells.push(entry);
        return cell;
      });
    },
    gadget: (cell, opts) => {
      const entry = cellOf.get(cell);
      if (!entry) throw new Error(`EMS.gadget called on something that is not a grid cell (${opts && opts.title})`);
      gadgets.push({ entry, opts });
      return inert();
    },
  };
  // Only what function-valued subtitles read: the time-zone label and `fmt.time` (kept as a token).
  real.config = new Proxy({ tzLabel: 'Pakistan Time' }, { get: (t, k) => (k in t ? t[k] : inert()) });
  real.fmt = new Proxy({ time: () => '{start}' }, { get: (t, k) => (k in t ? t[k] : inert()) });
  const EMS = new Proxy(real, { get: (t, k) => (k in t ? t[k] : inert()) });
  const sandbox = { EMS, console };
  sandbox.window = sandbox;
  sandbox.document = inert();
  sandbox.localStorage = inert();
  return { sandbox, EMS, grids, gadgets, reset: () => { grids.length = 0; gadgets.length = 0; cellOf.clear(); } };
}

/** Output is formatted with the API's prettier so `pnpm --filter api lint` (prettier --check) stays green. */
async function formatJson(text, file) {
  let prettier;
  try {
    prettier = createRequire(path.join(here, '..', '..', 'apps', 'api', 'package.json'))('prettier');
  } catch {
    throw new Error('prettier is not installed (run pnpm install): the generated JSON is formatted with it');
  }
  const cfg = (await prettier.resolveConfig(file, { editorconfig: true })) ?? {};
  return prettier.format(text, { ...cfg, parser: 'json', filepath: file });
}

const clone = (v) => JSON.parse(JSON.stringify(v));

function spanFor(w, cols) {
  const ideal = (12 * w) / cols;
  return GRID_SPANS.reduce((best, s) => (Math.abs(s - ideal) < Math.abs(best - ideal) ? s : best), GRID_SPANS[0]);
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Reads the snapshot and returns `{ files: {name -> JSON text}, dashboards: [...] }`. Throws on unknown titles. */
export async function buildDashboards() {
  const sb = makeSandbox();
  const ctx = vm.createContext(sb.sandbox);
  for (const f of ['core/library.js', ...VIEW_FILES.map((n) => `views/${n}`)]) {
    const code = await readFile(path.join(SNAP, f), 'utf8');
    vm.runInContext(code, ctx, { filename: f });
  }
  const lib = sb.EMS.getLibrary('dashboards');
  const folders = lib && clone(lib.folders); // plain main-realm objects (the originals belong to the vm context)
  if (!folders) throw new Error('the mockup registered no dashboards library');

  const dashboards = [];
  for (const folder of folders) {
    if (folder.id === 'my') continue;
    for (const [pos, item] of folder.items.entries()) {
      const route = `${folder.id}/${item.id}`;
      if (SKIP_ROUTES.has(route)) continue;
      const render = sb.EMS.getView('dashboards', route);
      if (!render) throw new Error(`no view registered for ${route}`);
      sb.reset();
      render(inert(), inert());
      if (!sb.grids.length || !sb.gadgets.length) throw new Error(`${route}: the view built no grid or gadgets`);
      const grid = sb.grids[0];
      const cols = grid.layout.cols || 3;
      const docId = `sys-${folder.id}-${item.id}`;
      const gadgetDocs = sb.gadgets.map(({ entry, opts }, i) => {
        const key = `${route}#${entry.index}`;
        const type = TYPE_BY_POSITION[key] ?? (route === HEATMAP_ROUTE ? 'heatmap' : TYPE_BY_TITLE[opts.title]);
        if (!type) throw new Error(`${route}: no GadgetType for the gadget titled "${opts.title}" - add it to TYPE_BY_TITLE`);
        const periods = Array.isArray(opts.periods) ? [...opts.periods] : [];
        const w = entry.spec.w ?? 1;
        const h = entry.spec.h ?? 1;
        const cell = { w, h };
        if (entry.spec.c) cell.c = entry.spec.c;
        if (entry.spec.r) cell.r = entry.spec.r;
        const g = {
          id: `g${i + 1}`,
          type,
          title: TITLE_OVERRIDES[opts.title] ?? opts.title,
          span: spanFor(w, cols),
          sources: [],
          cell,
        };
        const period = opts.period ?? periods[0];
        if (period) g.period = period;
        if (periods.length) g.periods = periods;
        if (opts.trendId) g.trendId = opts.trendId;
        if (opts.badge && !NO_BADGE_TYPES.has(type) && !NO_BADGE_TITLES.has(opts.title)) g.badge = opts.badge;
        let subtitle;
        if (typeof opts.subtitle === 'string') subtitle = opts.subtitle;
        else if (typeof opts.subtitle === 'function') {
          subtitle = String(opts.subtitle(SUBTITLE_PERIOD));
        }
        if (subtitle) g.subtitle = subtitle;
        g.options = {
          ...(OPTIONS_BY_POSITION[key] ? clone(OPTIONS_BY_POSITION[key]) : {}),
          ...(OPTIONS_BY_TITLE[opts.title] ? clone(OPTIONS_BY_TITLE[opts.title]) : {}),
        };
        return g;
      });
      const layout = { cols, rows: grid.layout.rows || 1 };
      if (grid.layout.minRow) layout.minRow = grid.layout.minRow;
      if (grid.layout.gap != null) layout.gap = grid.layout.gap;
      dashboards.push({
        file: `${folder.id}__${item.id}.json`,
        folderId: folder.id,
        folderName: folder.name,
        itemId: item.id,
        order: pos,
        doc: { id: docId, name: item.name, schemaVersion: 1, layout, gadgets: gadgetDocs },
        badge: item.badge ?? null,
      });
    }
  }

  const files = {};
  for (const d of dashboards) files[d.file] = await formatJson(JSON.stringify(d.doc), path.join(OUT_DIR, d.file));
  const manifest = {
    generatedFrom: 'tools/redesign/mockup-snapshot (js/core/library.js, js/views/dash-*.js)',
    folders: folders
      .filter((f) => f.id !== 'my')
      .map((f) => ({
        id: f.id,
        name: f.name,
        items: dashboards
          .filter((d) => d.folderId === f.id)
          .map((d) => ({ id: d.itemId, name: d.doc.name, file: d.file, ...(d.badge ? { badge: d.badge } : {}) })),
      })),
  };
  files[MANIFEST_NAME] = await formatJson(JSON.stringify(manifest), path.join(OUT_DIR, MANIFEST_NAME));
  return { files, dashboards, manifest };
}

/** Compares generated text with the files on disk. Returns the list of differing file names. */
export async function drift(files, dirs = OUT_DIRS) {
  const bad = [];
  for (const dir of [].concat(dirs)) bad.push(...(await driftOne(files, dir)));
  return bad;
}

async function driftOne(files, dir) {
  const bad = [];
  let existing = [];
  try {
    existing = (await readdir(dir)).filter((n) => n.endsWith('.json'));
  } catch {
    existing = [];
  }
  for (const [name, text] of Object.entries(files)) {
    let cur = null;
    try {
      cur = (await readFile(path.join(dir, name), 'utf8')).replace(/\r\n/g, '\n');
    } catch {
      /* missing */
    }
    if (cur !== text) bad.push(dir === OUT_DIR ? name : `${path.relative(path.join(here, '..', '..'), path.join(dir, name))}`);
  }
  for (const n of existing) if (!(n in files)) bad.push(`${n} (stale, not produced by the mockup)`);
  return bad;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const check = process.argv.includes('--check');
  const { files } = await buildDashboards();
  if (check) {
    const bad = await drift(files);
    if (bad.length) {
      console.error(`system dashboards drifted from the mockup snapshot:\n  ${bad.join('\n  ')}\nRun: node tools/redesign/extract-dashboards.mjs`);
      process.exit(1);
    }
    console.log(`system dashboards match the mockup snapshot (${Object.keys(files).length - 1} dashboards).`);
  } else {
    for (const dir of OUT_DIRS) {
      await mkdir(dir, { recursive: true });
      for (const [name, text] of Object.entries(files)) await writeFile(path.join(dir, name), text);
      console.log(`wrote ${Object.keys(files).length} files to ${path.relative(process.cwd(), dir)}`);
    }
  }
}
