import {
  defaultPeriodFor,
  type DashboardDoc,
  type GadgetDoc,
  type GadgetSource,
  type GadgetType,
  type HierarchyResponse,
} from '@qtech-ems/contracts';
import { RETIRED_PREFIX, UNASSIGNED_PREFIX, unassignedKey } from '@/shared/hierarchy';
import { getGadgetDefinition } from '../gadgets/registry';
import {
  gadgetTypeLabel,
  v2Cols,
  v2DefaultCellW,
  v2PeriodsFor,
  v2TypeLabel,
  type GadgetUi,
} from './gadgetTypes';

/** A new empty dashboard (name is replaced by Save as). */
export function blankDashboard(name = 'New dashboard'): DashboardDoc {
  return { id: 'new', name, schemaVersion: 1, gadgets: [] };
}

/** First "g<n>" not used by the dashboard. */
export function nextGadgetId(doc: DashboardDoc): string {
  const used = new Set(doc.gadgets.map((g) => g.id));
  for (let n = doc.gadgets.length + 1; ; n++) if (!used.has(`g${n}`)) return `g${n}`;
}

/**
 * A gadget of the given type with that type's defaults. v1 reads the v1 definition. v2 reads the contract
 * (`GADGET_META`) and the seeded dashboards' widths, so load order never changes a name or a period.
 */
export function newGadget(doc: DashboardDoc, type: GadgetType, ui: GadgetUi = 'v1'): GadgetDoc {
  if (ui === 'v2') {
    const periods = v2PeriodsFor(type);
    return {
      id: nextGadgetId(doc),
      type,
      title: v2TypeLabel(type),
      // `span` is not used by the v2 grid; the width is the cell
      span: 6,
      cell: { w: v2DefaultCellW(type, v2Cols(doc)), h: 1 },
      sources: [],
      // a type with no period control (weather) stores the schema default, as the seeded dashboards do
      period: periods[0] ?? 'today_over_yesterday',
      compare: 'none',
      ...(periods.length > 0 ? { periods: [...periods] } : {}),
      options: {},
    };
  }
  const def = getGadgetDefinition(type);
  return {
    id: nextGadgetId(doc),
    type,
    title: gadgetTypeLabel(type),
    span: def?.defaultSpan ?? 6,
    sources: [],
    period: def?.defaultPeriod ?? defaultPeriodFor(type) ?? 'today_over_yesterday',
    compare: 'none',
    options: {},
  };
}

export const addGadget = (doc: DashboardDoc, gadget: GadgetDoc): DashboardDoc => ({
  ...doc,
  gadgets: [...doc.gadgets, gadget],
});

export const removeGadget = (doc: DashboardDoc, id: string): DashboardDoc => ({
  ...doc,
  gadgets: doc.gadgets.filter((g) => g.id !== id),
});

export const replaceGadget = (doc: DashboardDoc, gadget: GadgetDoc): DashboardDoc => ({
  ...doc,
  gadgets: doc.gadgets.map((g) => (g.id === gadget.id ? gadget : g)),
});

/** Move one position up (-1) or down (+1); no-op at the ends. Position is list order. */
export function moveGadget(doc: DashboardDoc, id: string, dir: -1 | 1): DashboardDoc {
  const from = doc.gadgets.findIndex((g) => g.id === id);
  const to = from + dir;
  if (from < 0 || to < 0 || to >= doc.gadgets.length) return doc;
  const gadgets = [...doc.gadgets];
  [gadgets[from], gadgets[to]] = [gadgets[to]!, gadgets[from]!];
  return { ...doc, gadgets };
}

/** Stored sources -> SourcesPicker selection ids. A device shows as its meter node when it is placed. */
export function sourcesToSelection(
  sources: readonly GadgetSource[],
  hierarchy: HierarchyResponse | undefined,
): string[] {
  const meterNode = new Map<string, string>();
  for (const n of hierarchy?.nodes ?? []) if (n.deviceId) meterNode.set(n.deviceId, n.id);
  const out = sources.map((s) =>
    s.kind === 'node' ? s.id : (meterNode.get(s.id) ?? unassignedKey(s.id)),
  );
  return [...new Set(out)];
}

/** SourcesPicker selection ids -> stored sources: nodes by id, unassigned devices as device sources. */
export function selectionToSources(selection: readonly string[]): GadgetSource[] {
  return selection.map((id): GadgetSource => {
    if (id.startsWith(UNASSIGNED_PREFIX))
      return { kind: 'device', id: id.slice(UNASSIGNED_PREFIX.length) };
    if (id.startsWith(RETIRED_PREFIX)) return { kind: 'node', id: id.slice(RETIRED_PREFIX.length) };
    return { kind: 'node', id };
  });
}

/** Read "a.b" from an options object. */
export function getPath(obj: Record<string, unknown>, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], obj);
}

/** Immutable set of "a.b" in an options object; undefined removes the key. */
export function setPath(
  obj: Record<string, unknown>,
  path: string,
  value: unknown,
): Record<string, unknown> {
  const [head, ...rest] = path.split('.');
  const next = { ...obj };
  if (rest.length === 0) {
    if (value === undefined) delete next[head!];
    else next[head!] = value;
    return next;
  }
  const child = setPath((obj[head!] as Record<string, unknown>) ?? {}, rest.join('.'), value);
  if (Object.keys(child).length === 0) delete next[head!];
  else next[head!] = child;
  return next;
}
