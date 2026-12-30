// Route config files: apps/web/e2e/fidelity/routes/<name>.json, one per check, so page tasks never edit a shared list.
//
//   { "ref": "19",                         route id (or name) from ROUTES; supplies the mockup hash route and defaults
//     "app": "/__fidelity/kit-01",         optional app path override (the mockup side still uses `ref`)
//     "query": "fixture=mockup&ui=v2",     query appended to the app url
//     "sizes": ["1920x1080","1366x768"],   optional, default both
//     "boxes": ["topbar","tabs"],          optional subset of BOX_SPECS names (default all)
//     "clip": "#topbar",                   optional: screenshot and diff only this element's box (taken from the mockup)
//     "mask": [".tb-clock"],               optional extra selectors masked on both sides in the "masked" pass
//     "maskCap": 70,                       optional max masked share of the area, in percent; needs an allow entry {"row": "DEV-nnn", "maskCap": true, "note": "..."}
//     "steps": [{"click":"..."}],          optional, replaces the route's click path (both sides)
//     "limits": {"maskedMaxPct": 2, "unmaskedMaxPct": 2},   optional, can only be TIGHTER than the defaults (3 / 8 %)
//     "disabled": "reason",                skip this check (listed in the report); use for a page whose code is not merged yet
//     "allow": [{ "row": "DEV-016", "box": "tabs#2", "maxMaskedPct": 5, "maxUnmaskedPct": 9, "note": "why" }],   pixel allowances are capped at 20 %; unknown keys fail
//                                              ("size": "1920x1080" on an entry makes its pixel limits count at that size only; not with box or maskCap)
//     "note": "free text" }
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { BOX_SPECS, parseSize, ROUTES, SIZES } from './routes.mjs';

const KEYS = new Set(['ref', 'app', 'query', 'sizes', 'boxes', 'clip', 'mask', 'maskCap', 'steps', 'allow', 'note', 'limits', 'disabled']);

/** Validate and resolve one parsed config into a job the runner understands. Throws one Error listing every problem. */
export function resolveConfig(name, cfg, routes = ROUTES) {
  const problems = [];
  for (const k of Object.keys(cfg)) if (!KEYS.has(k)) problems.push(`unknown key "${k}"`);
  const base = routes.find((r) => r.id === cfg.ref || r.name === cfg.ref);
  if (!base) problems.push(`"ref" ${JSON.stringify(cfg.ref)} is not a route id or name in tools/redesign/lib/routes.mjs`);
  let sizes = SIZES;
  if (cfg.sizes !== undefined) {
    if (!Array.isArray(cfg.sizes) || cfg.sizes.length === 0 || cfg.sizes.some((x) => typeof x !== 'string')) problems.push('"sizes" must be a non-empty array of "WIDTHxHEIGHT" strings');
    else {
      try {
        sizes = cfg.sizes.map(parseSize);
      } catch (e) {
        problems.push(e.message);
      }
    }
  }
  const strList = (k) => cfg[k] !== undefined && (!Array.isArray(cfg[k]) || cfg[k].some((x) => typeof x !== 'string' || !x));
  if (strList('mask')) problems.push('"mask" must be an array of non-empty selector strings');
  if (strList('boxes')) problems.push('"boxes" must be an array of box names');
  if (cfg.clip !== undefined && (typeof cfg.clip !== 'string' || !cfg.clip)) problems.push('"clip" must be a non-empty selector string');
  if (cfg.steps !== undefined) {
    const okStep = (s) => s && typeof s === 'object' && !Array.isArray(s) && Object.keys(s).length === 1 && typeof s.click === 'string' && s.click;
    if (!Array.isArray(cfg.steps) || !cfg.steps.every(okStep)) problems.push('"steps" must be an array of {"click": "<selector>"} objects');
  }
  if (cfg.allow !== undefined && !Array.isArray(cfg.allow)) problems.push('"allow" must be an array');
  if (cfg.maskCap !== undefined && !(Array.isArray(cfg.allow) && cfg.allow.some((e) => e && e.maskCap === true && e.row !== undefined))) {
    problems.push('"maskCap" needs an allow entry that cites an approved row: {"row": "DEV-nnn", "maskCap": true, "note": "why"}');
  }
  const specNames = BOX_SPECS.map((s) => s.name);
  for (const b of Array.isArray(cfg.boxes) ? cfg.boxes : []) if (!specNames.includes(b)) problems.push(`unknown box "${b}" (known: ${specNames.join(', ')})`);
  if (cfg.app !== undefined && !String(cfg.app).startsWith('/')) problems.push('"app" must be a path starting with /');
  if (cfg.maskCap !== undefined && !(cfg.maskCap > 0 && cfg.maskCap <= 100)) problems.push('"maskCap" must be in (0, 100]');
  for (const [k, v] of Object.entries(cfg.limits ?? {})) {
    if (!['maskedMaxPct', 'unmaskedMaxPct'].includes(k) || !(typeof v === 'number' && v > 0)) problems.push(`"limits.${k}" must be maskedMaxPct or unmaskedMaxPct with a positive number`);
  }
  if (cfg.disabled !== undefined && (typeof cfg.disabled !== 'string' || !cfg.disabled)) problems.push('"disabled" must be a non-empty reason string');
  if (problems.length) throw new Error(`route config ${name}: ${problems.join('; ')}`);
  const route = {
    ...base,
    app: cfg.app ?? base.app,
    steps: cfg.steps ?? base.steps,
    maskCap: cfg.maskCap ?? base.maskCap,
  };
  const boxSpecs = Array.isArray(cfg.boxes) ? BOX_SPECS.filter((s) => cfg.boxes.includes(s.name)) : BOX_SPECS;
  return {
    id: name,
    name: base.name,
    route,
    query: cfg.query ?? 'fixture=mockup&ui=v2',
    sizes,
    boxSpecs,
    clip: cfg.clip,
    mask: cfg.mask ?? [],
    allow: cfg.allow ?? [],
    limits: cfg.limits ?? {},
    disabled: cfg.disabled,
    note: cfg.note,
  };
}

/** Load every *.json in dir (sorted by name). */
export async function loadRouteConfigs(dir, routes = ROUTES) {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
  const jobs = [];
  for (const f of files) {
    let cfg;
    try {
      cfg = JSON.parse(await readFile(path.join(dir, f), 'utf8'));
    } catch (e) {
      throw new Error(`route config ${f}: not valid JSON (${e.message})`);
    }
    jobs.push(resolveConfig(f.replace(/\.json$/, ''), cfg, routes));
  }
  return jobs;
}

/** A job for a plain route (the old `--routes` mode): no config, all boxes, no clip. */
export function plainJob(route, query) {
  return { id: route.id, name: route.name, route, query, sizes: SIZES, boxSpecs: BOX_SPECS, clip: undefined, mask: [], allow: [] };
}
