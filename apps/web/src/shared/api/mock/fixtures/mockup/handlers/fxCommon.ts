import type { HierarchyKind } from '@qtech-ems/contracts';
import { getMockupData, type MockupData } from '../demo-data';
import type { Selection } from '../types';
import { FIXTURE_SITE_ID, fixtureHierarchyDoc } from './topology';
import { json, type MockContext } from '../../../handlers/types';

/**
 * Shared helpers of the FX2 fixture handlers (energy, balance, health, events, alarms, cost, weather, trends).
 *
 * Time: the demo data stores Asia/Karachi wall-clock as UTC ms ("F1 time"). The API speaks real instants, so
 * `f1(realMs) = realMs + 5 h` and `real(f1Ms) = f1Ms - 5 h`.
 *
 * Ids: node ids and device ids are the demo data's ids (`m01`..`m12`, `area-a`, `utilities`, ...). The site root
 * is `FX_SITE_ID` (from FX1 topology.ts); the node model is FX1's `fixtureHierarchyDoc()` (see `fxNodes()`).
 */
export const FX_SITE_ID = FIXTURE_SITE_ID;
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const PKT_OFFSET = 5 * HOUR;

export const data = (): MockupData => getMockupData();

export const toF1 = (realMs: number): number => realMs + PKT_OFFSET;
export const fromF1 = (f1Ms: number): number => f1Ms - PKT_OFFSET;
/** UTC ISO instant of an F1 time. */
export const isoOf = (f1Ms: number): string => new Date(fromF1(f1Ms)).toISOString();
/** Site-local ISO (+05:00) of an F1 time (the F1 value already is the wall clock). */
export const siteIsoOf = (f1Ms: number): string =>
  new Date(f1Ms).toISOString().replace('Z', '+05:00');

export const bad = (message: string) =>
  json({ statusCode: 400, error: 'Bad Request', message }, 400);
export const missing = (message: string) =>
  json({ statusCode: 404, error: 'Not Found', message }, 404);

/** `from`/`to` query parameters as F1 times; null when absent, unparsable or empty. */
export function parseRange(q: URLSearchParams): { from: number; to: number } | null {
  const from = Date.parse(q.get('from') ?? '');
  const to = Date.parse(q.get('to') ?? '');
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
  return { from: toF1(from), to: toF1(to) };
}

export type FxGrain = 'hour' | 'day' | 'month';
export const parseGrain = (q: URLSearchParams, dflt: FxGrain = 'day'): FxGrain => {
  const g = q.get('grain');
  return g === 'hour' || g === 'day' || g === 'month' ? g : dflt;
};

/** Comma-separated and/or repeated parameter values. */
export const listParam = (q: URLSearchParams, name: string): string[] =>
  q
    .getAll(name)
    .flatMap((s) => s.split(','))
    .map((s) => s.trim())
    .filter(Boolean);

export interface FxNode {
  id: string;
  parentId: string | null;
  kind: HierarchyKind;
  name: string;
  deviceId: string | null;
  isTotal: boolean;
  retired: boolean;
}

const isDiagram = (k: string) => k === 'supply' || k === 'transformer';

/**
 * The mockup tree as contract-shaped nodes, exactly FX1's `fixtureHierarchyDoc()` (the single topology): the
 * incomer and the areas hang under the transformer. The contracts planner looks through supply and
 * transformer nodes itself; use `meteredChildrenOf` for the same look-through elsewhere.
 */
export function fxNodes(): FxNode[] {
  const d = data();
  return fixtureHierarchyDoc().nodes.map((n) => ({
    id: n.id,
    parentId: n.parentId,
    kind: n.kind,
    name: n.name,
    deviceId: n.deviceId ?? null,
    isTotal: n.isTotal,
    retired: !!d.node(n.id)?.retired,
  }));
}

/**
 * Children of a node with supply and transformer nodes looked through (same rule as `planNodeEnergy`): a node
 * under them belongs to the nearest non-diagram ancestor. Diagram nodes are never returned.
 */
export function meteredChildrenOf(id: string, nodes: FxNode[] = fxNodes()): FxNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const meteredParent = (n: FxNode): string | null => {
    let p = n.parentId;
    for (let hops = 0; p !== null && hops <= nodes.length; hops++) {
      const parent = byId.get(p);
      if (!parent || !isDiagram(parent.kind)) return p;
      p = parent.parentId;
    }
    return null;
  };
  return nodes.filter((n) => !isDiagram(n.kind) && meteredParent(n) === id);
}

/** Active (non-retired) meters of the demo data, the incomer first. */
export const activeDeviceIds = (): string[] =>
  data()
    .meters()
    .map((m) => m.id);

/** Resolves a node or device id to a demo-data id; the site root is the empty selection (site total). */
export function resolveId(id: string): string | null | undefined {
  if (id === FX_SITE_ID) return null;
  return data().nodes[id] ? id : undefined;
}

/** A selection from ids: unknown ids make it `undefined` (caller answers 404). */
export function selectionOf(ids: string[]): Selection | undefined {
  const out: string[] = [];
  for (const raw of ids) {
    const r = resolveId(raw);
    if (r === undefined) return undefined;
    if (r === null) return null; // the site root: the site total meter
    out.push(r);
  }
  return out;
}

/**
 * Fixture switches that survive the redirect from `/`: `?fixtureTariff=1`, `?fixtureWeather=offline`.
 * Read from the current URL first (and remembered for the tab), else from sessionStorage. `off`/`0` clears.
 */
export function fixtureFlag(name: string, ctx?: Pick<MockContext, 'url'>): string | null {
  const key = `ems.fx.${name}`;
  const search = globalThis.location?.search ?? '';
  const fromUrl = new URLSearchParams(search).get(name) ?? ctx?.url.searchParams.get(name) ?? null;
  try {
    if (fromUrl !== null) {
      if (fromUrl === '' || fromUrl === '0' || fromUrl === 'off') sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, fromUrl);
      return fromUrl === '' || fromUrl === '0' || fromUrl === 'off' ? null : fromUrl;
    }
    return sessionStorage.getItem(key);
  } catch {
    return fromUrl && fromUrl !== '0' && fromUrl !== 'off' ? fromUrl : null;
  }
}
