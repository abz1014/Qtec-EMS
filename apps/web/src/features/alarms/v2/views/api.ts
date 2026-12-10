import {
  ALARM_VIEW_SCHEMA_VERSION,
  AlarmViewDocSchema,
  type AlarmView,
  type AlarmViewDoc,
  type HierarchyResponse,
} from '@qtech-ems/contracts';
import { pruneNested, resolveSources, resolvedDeviceIds } from '@/shared/hierarchy';
import {
  ALARMS_PAGES,
  CATEGORY_LABELS,
  DEFAULT_TOOLBAR,
  KIND_LABELS,
  NO_DEVICE,
  type AlarmsPageDef,
  type ToolbarState,
} from '../model';

/**
 * Saved alarm views (B2.5b): conversion between the alarm toolbar and a stored `AlarmViewDoc` (library kind
 * `alarm_view`), and the resolution of a stored doc's sources against the hierarchy. Pure, so it is unit tested
 * without a browser. A view never changes its filter silently: whatever cannot be applied gets a visible note.
 */

/** Doc `view` of each list page a view can be saved from (By Priority and System Events cannot be saved). */
const VIEW_OF_PAGE: Partial<Record<string, AlarmView>> = {
  active: 'active',
  unacked: 'unacked',
  history: 'recent',
};
const PAGE_OF_VIEW: Partial<Record<AlarmView, string>> = {
  active: 'active',
  unacked: 'unacked',
  recent: 'history',
};

/** Whether the page has a toolbar that can be stored as a view. */
export const canSaveView = (page: AlarmsPageDef): boolean => VIEW_OF_PAGE[page.id] !== undefined;

/** The page a stored view opens on, or null when its `view` has no list page here (`all`, `system_health`). */
export function pageOfView(view: AlarmView): AlarmsPageDef | null {
  const id = PAGE_OF_VIEW[view];
  return ALARMS_PAGES.find((p) => p.id === id) ?? null;
}

export const NO_METERS_REASON = 'This filter matches no meters, so it cannot be saved';
export const TOO_MANY_REASON = 'Too many meters for a saved view (max 50); pick a smaller area';
const MAX_DEVICES = 50;

/** The doc of a toolbar, or the reason it cannot be saved. */
export type SaveCheck = { ok: true; doc: AlarmViewDoc } | { ok: false; reason: string };

/**
 * The doc of the toolbar of a page: period, priority, kind, category, search, the picked sources (device ids, plus
 * the node when one was picked) and the page size when it is not the default. A toolbar that matches nothing (sources
 * picked but no live meter among them) or that names more than 50 meters is refused: a doc without sources means the
 * whole site, so saving it would widen the filter.
 */
export function toolbarToDoc(
  page: AlarmsPageDef,
  t: ToolbarState,
  sourceIds: readonly string[],
): SaveCheck {
  const view = VIEW_OF_PAGE[page.id];
  if (!view) return { ok: false, reason: 'This page has no filter to save' };
  const real = t.deviceIds.filter((d) => d !== NO_DEVICE);
  if ((t.deviceIds.length > 0 || sourceIds.length > 0) && real.length === 0)
    return { ok: false, reason: NO_METERS_REASON };
  if (real.length > MAX_DEVICES) return { ok: false, reason: TOO_MANY_REASON };
  const doc = {
    schemaVersion: ALARM_VIEW_SCHEMA_VERSION,
    view,
    priority: [...t.priority],
    category: t.category ? t.category.split(',') : [],
    kind: t.kind ? t.kind.split(',') : [],
    deviceIds: real,
    nodeId: sourceIds.length === 1 ? sourceIds[0]! : null,
    shelved: t.shelvedOnly ? 'only' : 'exclude',
    q: t.q.trim(),
    period: t.period,
    ...(t.pageSize !== DEFAULT_TOOLBAR.pageSize ? { pageSize: t.pageSize } : {}),
  };
  const r = AlarmViewDocSchema.safeParse(doc);
  return r.success
    ? { ok: true, doc: r.data }
    : { ok: false, reason: 'This filter cannot be saved' };
}

/** What a stored doc puts on the toolbar, and what could not be applied. */
export interface LoadedView {
  toolbar: ToolbarState;
  /** Node ids the sources picker shows. */
  sourceIds: string[];
  /** Visible notes: meters left out (retired or removed) and settings this screen cannot apply. */
  notes: string[];
}

const PAGE_SIZES: readonly ToolbarState['pageSize'][] = [10, 25, 50, 100];

/**
 * The toolbar state of a stored doc. Sources are checked against the hierarchy: a retired or removed meter is
 * dropped and named in a note (a retired meter is never counted). When a view had sources and none are left, the
 * list matches nothing (never everything), and the note says why.
 */
export function docToState(doc: AlarmViewDoc, h: HierarchyResponse | undefined): LoadedView {
  const notes: string[] = [];
  const hadSources = doc.deviceIds.length > 0 || doc.nodeId !== null;
  let deviceIds: string[] = [];
  let sourceIds: string[] = [];
  if (hadSources && h) {
    const retired = new Set(h.retired.map((r) => r.id));
    const nameOf = new Map<string, string>();
    const live = new Set<string>();
    for (const n of h.nodes) {
      if (n.kind === 'meter' && n.deviceId) {
        nameOf.set(n.deviceId, n.name);
        if (!retired.has(n.deviceId)) live.add(n.deviceId);
      }
    }
    for (const d of h.unassigned) {
      nameOf.set(d.id, d.name);
      live.add(d.id);
    }
    for (const d of h.retired) nameOf.set(d.id, d.name);
    const node = doc.nodeId ? h.nodes.find((n) => n.id === doc.nodeId) : undefined;
    if (doc.nodeId && !node)
      notes.push(
        'A source of this view (a hierarchy node) no longer exists, so it is not applied.',
      );
    const stored =
      doc.deviceIds.length > 0
        ? doc.deviceIds
        : node
          ? resolvedDeviceIds(resolveSources(pruneNested([node.id], h), h))
          : [];
    for (const id of stored) {
      if (live.has(id)) deviceIds.push(id);
      else if (retired.has(id))
        notes.push(`${nameOf.get(id) ?? id}: retired meter, not shown and not counted.`);
      else notes.push(`${nameOf.get(id) ?? id}: this meter no longer exists, so it is left out.`);
    }
    deviceIds = [...new Set(deviceIds)];
    const picked = new Set(deviceIds);
    sourceIds = node
      ? [node.id]
      : h.nodes
          .filter((n) => n.kind === 'meter' && n.deviceId && picked.has(n.deviceId))
          .map((n) => n.id);
    if (deviceIds.length === 0)
      notes.push('None of the sources of this view can be shown, so no alarms are listed.');
  } else if (hadSources) {
    // The hierarchy is still loading: hold the filter on "nothing" instead of showing every alarm.
    deviceIds = [NO_DEVICE];
  }
  const kinds = doc.kind.map((k) => KIND_LABELS[k] ?? k);
  if (kinds.length > 1) notes.push(`This view filters several kinds: ${kinds.join(', ')}.`);
  const cats = doc.category.map((c) => CATEGORY_LABELS[c] ?? c);
  if (cats.length > 1) notes.push(`This view filters several categories: ${cats.join(', ')}.`);
  if (doc.shelved === 'include')
    notes.push(`The shelved setting of this view (${doc.shelved}) is not applied here.`);
  const sized = PAGE_SIZES.find((n) => n === doc.pageSize);
  if (doc.pageSize !== undefined && sized === undefined)
    notes.push(
      `${doc.pageSize} rows per page is not offered here; ${DEFAULT_TOOLBAR.pageSize} are shown.`,
    );
  const pageSize = sized ?? DEFAULT_TOOLBAR.pageSize;
  const toolbar: ToolbarState = {
    priority: doc.priority,
    kind: doc.kind.join(','),
    category: doc.category.join(','),
    q: doc.q,
    period: doc.period,
    pageSize,
    deviceIds: hadSources && deviceIds.length === 0 ? [NO_DEVICE] : deviceIds,
    ...(doc.shelved === 'only' ? { shelvedOnly: true } : {}),
  };
  return { toolbar, sourceIds, notes };
}
