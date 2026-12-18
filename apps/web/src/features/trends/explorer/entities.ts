import {
  TREND_SCHEMA_VERSION,
  TrendDocSchema,
  type HierarchyResponse,
  type TrendDoc,
} from '@qtech-ems/contracts';
import { UNASSIGNED_PREFIX } from '@/shared/hierarchy/model';
import { resolveSources } from '@/shared/hierarchy/resolveSources';
import { siteIso } from '../v2/saved/api';
import type { TrendPeriodId } from '../v2/model';
import { MAX_SERIES, type EntityIn } from './model';
import { RANGE_IDS } from './urlState';

/** Root node of the hierarchy (the site), or null while there is none. */
export const siteRoot = (h: HierarchyResponse | undefined) =>
  h?.nodes.find((n) => n.parentId === null) ?? null;

/** True when the selection is the site node alone (an empty selection means the site node). */
export function isSiteSelection(sel: readonly string[], h: HierarchyResponse | undefined): boolean {
  const root = siteRoot(h);
  return sel.length === 0 || (sel.length === 1 && root !== null && sel[0] === root.id);
}

export interface ResolvedEntities {
  entities: EntityIn[];
  /** Why a selected node is not plotted (retired, no total meter, removed). */
  notes: string[];
}

/**
 * What the selection plots. A meter is read directly (`dev:`); an area, transformer or the site is read through its
 * own Total meter (`node:`, the API resolves it); nothing is ever summed. A retired meter, a node with no Total meter
 * (it would be a sum) and a removed node are left out with a note.
 */
export function resolveEntities(
  sel: readonly string[],
  h: HierarchyResponse | undefined,
): ResolvedEntities {
  if (!h) return { entities: [], notes: [] };
  const ids = sel.length ? sel : siteRoot(h) ? [siteRoot(h)!.id] : [];
  const entities: EntityIn[] = [];
  const notes: string[] = [];
  const seen = new Set<string>();
  for (const r of resolveSources(ids, h, { aloneRetired: false })) {
    if (r.retiredExcluded || r.retiredDeviceIds.length > 0) {
      notes.push(`${r.label}: retired meter, not plotted.`);
    } else if (r.mode === 'device' && r.deviceIds.length === 1) {
      const d = r.deviceIds[0]!;
      if (!seen.has(`dev:${d}`)) {
        seen.add(`dev:${d}`);
        entities.push({ key: `dev:${d}`, name: r.label, kind: 'device', id: d, deviceId: d });
      }
    } else if (r.mode === 'total' && r.deviceIds.length === 1) {
      const id = r.selectionId;
      if (!seen.has(`node:${id}`)) {
        seen.add(`node:${id}`);
        entities.push({
          key: `node:${id}`,
          name: r.label,
          kind: 'node',
          id,
          deviceId: r.deviceIds[0]!,
        });
      }
    } else if (r.mode === 'unknown') {
      notes.push(`${r.label}: this selection no longer exists.`);
    } else {
      notes.push(
        `${r.label} has no total meter of its own, so there is no single line to draw. Pick a meter inside it.`,
      );
    }
  }
  return { entities, notes };
}

/** Tree ids of the meters named by device id (an old link): the placed meter's node, or `unassigned:<id>`. */
export function selFromDevices(
  deviceIds: readonly string[],
  h: HierarchyResponse,
): { sel: string[]; dropped: number } {
  const retired = new Set(h.retired.map((r) => r.id));
  const sel: string[] = [];
  let dropped = 0;
  for (const d of deviceIds) {
    const node = h.nodes.find((n) => n.kind === 'meter' && n.deviceId === d);
    if (retired.has(d)) dropped += 1;
    else if (node) sel.push(node.id);
    else if (h.unassigned.some((u) => u.id === d)) sel.push(`${UNASSIGNED_PREFIX}${d}`);
    else dropped += 1;
  }
  return { sel, dropped };
}

/* ---------- saved trends ---------- */

/** What the explorer needs to show a stored doc again, or null when it cannot without losing something. */
export interface DocState {
  sel: string[];
  tags: string[];
  range: TrendPeriodId;
  win: { from: number; to: number } | null;
}

/**
 * The explorer state of a stored doc, or null when the explorer cannot show it whole: series that are not a full
 * meters x parameters grid, labels, styles, comparisons, quality marks or a period the explorer does not offer. Such a
 * doc still opens in the viewer; only "Edit in builder" is withheld.
 */
export function docToExplorer(doc: TrendDoc, h: HierarchyResponse): DocState | null {
  if (doc.compare !== 'none' || doc.showQuality) return null;
  if (!doc.series.every((s) => s.style === 'line' && s.label === undefined)) return null;
  if (!(RANGE_IDS as readonly string[]).includes(doc.period)) return null;
  if (doc.series.length > MAX_SERIES) return null;
  const sources: string[] = [];
  const tags: string[] = [];
  for (const s of doc.series) {
    const key = `${s.source.kind}:${s.source.id}`;
    if (!sources.includes(key)) sources.push(key);
    if (!tags.includes(s.tagKey)) tags.push(s.tagKey);
  }
  const pairs = new Set(doc.series.map((s) => `${s.source.kind}:${s.source.id}|${s.tagKey}`));
  if (pairs.size !== doc.series.length || sources.length * tags.length !== pairs.size) return null;
  const sel: string[] = [];
  for (const src of sources) {
    const [kind, id] = [src.slice(0, src.indexOf(':')), src.slice(src.indexOf(':') + 1)];
    if (kind === 'node') sel.push(id);
    else {
      const m = selFromDevices([id], h);
      if (m.sel.length === 0) return null;
      sel.push(...m.sel);
    }
  }
  const win = doc.window
    ? { from: Date.parse(doc.window.from), to: Date.parse(doc.window.to) }
    : null;
  return {
    sel,
    tags,
    range: doc.period as TrendPeriodId,
    win: doc.period === 'window' ? win : null,
  };
}

export interface PlottedForDoc {
  series: ReadonlyArray<{ kind: 'device' | 'node'; id: string; tag: string; unit: string | null }>;
  range: TrendPeriodId;
  win: { from: number; to: number } | null;
  /** Units of axis 0 and axis 1 (left, right), as planned for the chart. */
  axisUnits: readonly string[];
  axisOf: ReadonlyArray<0 | 1>;
}

const LIVE_RANGES: readonly TrendPeriodId[] = ['last_24h', 'today', 'this_month'];

/** The stored doc of a plotted chart: one series per meter and parameter, the second unit on the right axis. */
export function explorerToDoc(p: PlottedForDoc): TrendDoc | null {
  if (p.series.length === 0) return null;
  if (p.range === 'window' && !p.win) return null;
  const doc = {
    schemaVersion: TREND_SCHEMA_VERSION,
    series: p.series.map((s, i) => ({
      source: { kind: s.kind, id: s.id },
      tagKey: s.tag,
      axis: p.axisOf[i] === 1 ? ('right' as const) : ('left' as const),
    })),
    period: p.range,
    ...(p.range === 'window' && p.win
      ? { window: { from: siteIso(p.win.from), to: siteIso(p.win.to) } }
      : {}),
    live: LIVE_RANGES.includes(p.range) && !p.series.some((s) => s.tag.startsWith('e_')),
    yAxes: {
      ...(p.axisUnits[0] ? { left: p.axisUnits[0] } : {}),
      ...(p.axisUnits[1] ? { right: p.axisUnits[1] } : {}),
    },
  };
  const r = TrendDocSchema.safeParse(doc);
  return r.success ? r.data : null;
}
