import {
  isNonMeteredKind,
  type HierarchyIcon,
  type HierarchyNode,
  type HierarchyResponse,
} from '@qtech-ems/contracts';
import { indexHierarchy, type HierarchyIndex } from '@/shared/hierarchy';

/**
 * One-line diagram auto-layout (port of the mockup's `js/views/sld-layout.js`). Pure geometry over the
 * hierarchy, meter-agnostic: retired meters are dropped, every leaf owns one slot, a group is as wide as its
 * children and is centred on them, so two drops of the same level never overlap whatever the shape.
 *
 * Contract shape: `site -> supply -> transformer -> (incomer meter [isTotal], areas, feeders, meters)`. Supply and
 * transformer are drawn only when configured (DEV-010), one branch per transformer. Without a supply the site's
 * own incomer and children form a single branch with no utility or transformer.
 */
export const M = {
  slot: 256 /* min width of one leaf slot: the plate and 16 between two plates */,
  pad: 28 /* outer padding */,
  busY: 330 /* y of the main bus */,
  cxU: 178 /* x of the utility column (first branch, absolute): room for its name at the largest size */,
  minGap: 230 /* min distance utility column -> incomer column */,
  breaker: 12 /* drop-relative y: breaker top */,
  plateTop: 44 /* drop-relative y of a meter's plate */,
  plateW: 240 /* width of a meter's plate (the faceplate's diagram size) */,
  plateH: 162 /* height of a meter's plate */,
  incomerTop: 136 /* y of the incomer's plate */,
  kwY: 66 /* drop-relative baseline of the sum of an area without a meter */,
  leafLoad: 218 /* drop-relative y: load icon top (32x32) */,
  leafName: 266 /* drop-relative baseline of first name line */,
  leafH: 306 /* drop-relative height of a leaf (two name lines) */,
  busRel: 120 /* drop-relative y of a sub-bus */,
  busRelMetered: 240 /* the same under an area that has its own meter */,
  groupName: 30 /* extra height under a group for its bold name */,
  /** Free space between two branches (two transformers side by side). */
  branchGap: 24,
} as const;

/** The three looks of a meter's plate. */
export type PlateSize = 'full' | 'diagram' | 'compact';

/** Which look a plate takes, from its width on screen in px (not from the zoom number). */
export function plateSizeFor(widthPx: number): PlateSize {
  if (widthPx >= 320) return 'full';
  return widthPx >= 200 ? 'diagram' : 'compact';
}

/** Largest size of a name outside the plates, in units: 11 px on screen at the smallest scale (0.62). */
export const NAME_MAX = 18;

export type LoadIconName = HierarchyIcon;

/** A node of the drawn tree: a metered leaf, or a group (area/feeder) with children and maybe its own total meter. */
export interface DrawNode {
  /** Hierarchy node id (the group or the meter node). */
  id: string;
  name: string;
  icon: LoadIconName;
  /** Device id of the meter drawn at this node (a meter node, or a group's non-retired `isTotal` meter). */
  deviceId: string | null;
  /** Meter node id behind `deviceId`, for stable keys. */
  meterNodeId: string | null;
  children: DrawNode[];
}

export interface OlItem {
  id: string;
  node: DrawNode;
  kind: 'leaf' | 'group';
  x0: number;
  w: number;
  y0: number;
  cx: number;
  H: number;
  nameLines: string[];
  children: OlItem[];
  busX1: number;
  busX2: number;
  busY: number;
  nameY: number;
  /** Device ids of the meters drawn below this item (leaf meters; the item's own meter only when it has none below). */
  busDeviceIds: string[];
  /** Device ids whose power adds up to this item (hierarchy resolver: an own total meter wins over its children). */
  sumDeviceIds: string[];
}

export interface OlBranch {
  key: string;
  supply: HierarchyNode | null;
  /** True for the first branch of a supply: it carries the utility column. */
  drawsUtility: boolean;
  transformer: HierarchyNode | null;
  incomerDeviceId: string | null;
  incomerName: string;
  cxU: number | null;
  cxI: number;
  busX1: number;
  busX2: number;
  roots: OlItem[];
  /** Device ids behind the branch total: the incomer, else the roots' sums. */
  totalDeviceIds: string[];
  x0: number;
  x1: number;
}

export interface OneLineModel {
  empty: boolean;
  width: number;
  height: number;
  branches: OlBranch[];
  /** Every item of every branch, depth first. */
  items: OlItem[];
  /** Device ids of every meter drawn (incomers and drops), in drawing order. */
  meterDeviceIds: string[];
}

export function textW(s: string, fs: number, bold = false): number {
  return String(s).length * fs * (bold ? 0.64 : 0.58);
}

/** Shortens `text` to at most `max` characters, ending in an ellipsis when it was cut. */
export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/**
 * The name of a utility or incomer, drawn right-aligned in a fixed column: two lines of at most `max` characters,
 * the rest cut with an ellipsis. Left alone, a long name ran past the left edge of the drawing and was cut off.
 * The caller puts the full name on the label's `<title>` (B-5, G24).
 */
export function sideName(name: string, max: number): string[] {
  return wrap(name, max).map((l) => clip(l, max));
}

/** Two-line word wrap of a load name (the mockup's rule). */
export function wrap(name: string, max: number): string[] {
  const words = String(name).split(/\s+/);
  const lines = [''];
  for (const wd of words) {
    const cur = lines[lines.length - 1]!;
    if (cur && `${cur} ${wd}`.length > max && lines.length < 2) lines.push(wd);
    else lines[lines.length - 1] = cur ? `${cur} ${wd}` : wd;
  }
  return lines;
}

function isRetiredMeter(n: HierarchyNode, idx: HierarchyIndex): boolean {
  return n.kind === 'meter' && !!n.deviceId && idx.retiredDeviceIds.has(n.deviceId);
}

const isLiveTotal = (k: HierarchyNode, idx: HierarchyIndex) =>
  k.kind === 'meter' && k.isTotal && !!k.deviceId && !isRetiredMeter(k, idx);

/** Hierarchy node -> drawn tree. Retired meters and groups with nothing left to draw disappear. */
function build(n: HierarchyNode, idx: HierarchyIndex): DrawNode | null {
  if (isNonMeteredKind(n.kind)) return null;
  if (n.kind === 'meter') {
    if (!n.deviceId || isRetiredMeter(n, idx)) return null;
    return {
      id: n.id,
      name: n.name,
      icon: n.icon ?? 'generic',
      deviceId: n.deviceId,
      meterNodeId: n.id,
      children: [],
    };
  }
  const kids = idx.children.get(n.id) ?? [];
  const total = kids.find((k) => isLiveTotal(k, idx)) ?? null;
  const rest = kids.filter((k) => k !== total);
  const children = rest.map((k) => build(k, idx)).filter((c): c is DrawNode => c !== null);
  if (children.length === 0 && !total) return null;
  return {
    id: n.id,
    name: n.name,
    icon: n.icon ?? total?.icon ?? 'generic',
    deviceId: total?.deviceId ?? null,
    meterNodeId: total?.id ?? null,
    children,
  };
}

function leafDevices(n: DrawNode): string[] {
  if (n.children.length === 0) return n.deviceId ? [n.deviceId] : [];
  return n.children.flatMap(leafDevices);
}

/**
 * Devices summed for a node: its own total meter when it has one (the ancestor wins), else the sum of the
 * children, each resolved the same way. A retired meter is never in the tree, so it is never counted.
 */
function sumDevices(n: DrawNode): string[] {
  if (n.deviceId) return [n.deviceId];
  return n.children.flatMap(sumDevices);
}

function width(n: DrawNode): number {
  if (n.children.length === 0) {
    const lines = wrap(n.name, 15);
    const lw = Math.max(...lines.map((l) => textW(l, NAME_MAX)));
    return Math.max(M.slot, Math.ceil(lw + 18));
  }
  const s = n.children.reduce((a, c) => a + width(c), 0);
  return Math.max(s, Math.ceil(textW(n.name, NAME_MAX, true) + 18));
}

function place(n: DrawNode, xLeft: number, y0: number, items: OlItem[]): OlItem {
  const wd = width(n);
  // an area with its own meter needs room for that plate above its bus
  const rel = n.deviceId ? M.busRelMetered : M.busRel;
  const it: OlItem = {
    id: n.id,
    node: n,
    kind: n.children.length === 0 ? 'leaf' : 'group',
    x0: xLeft,
    w: wd,
    y0,
    cx: xLeft + wd / 2,
    H: M.leafH,
    nameLines: wrap(n.name, 15),
    children: [],
    busX1: 0,
    busX2: 0,
    busY: 0,
    nameY: 0,
    busDeviceIds: [],
    sumDeviceIds: sumDevices(n),
  };
  items.push(it);
  if (it.kind === 'leaf') {
    it.busDeviceIds = n.deviceId ? [n.deviceId] : [];
    return it;
  }
  const tot = n.children.reduce((a, c) => a + width(c), 0);
  let x = xLeft + (wd - tot) / 2;
  for (const c of n.children) {
    const ci = place(c, x, y0 + rel, items);
    it.children.push(ci);
    x += ci.w;
  }
  const f = it.children[0]!;
  const l = it.children[it.children.length - 1]!;
  it.cx = (f.cx + l.cx) / 2;
  it.busX1 = Math.min(f.cx, it.cx);
  it.busX2 = Math.max(l.cx, it.cx);
  it.busY = y0 + rel;
  const mh = Math.max(...it.children.map((c) => c.H));
  it.nameY = y0 + rel + mh + 14;
  it.H = rel + mh + M.groupName;
  const below = leafDevices(n);
  it.busDeviceIds = below.length ? below : n.deviceId ? [n.deviceId] : [];
  return it;
}

interface BranchSpec {
  key: string;
  supply: HierarchyNode | null;
  drawsUtility: boolean;
  transformer: HierarchyNode | null;
  kids: readonly HierarchyNode[];
}

/** The branches to draw: one per transformer (a supply without one draws a single branch), else one for the site. */
function branchSpecs(idx: HierarchyIndex): BranchSpec[] {
  const root = idx.root;
  if (!root) return [];
  const siteKids = idx.children.get(root.id) ?? [];
  const supplies = siteKids.filter((k) => k.kind === 'supply');
  const others = siteKids.filter((k) => k.kind !== 'supply');
  const out: BranchSpec[] = [];
  let othersUsed = false;
  for (const s of supplies) {
    const sk = idx.children.get(s.id) ?? [];
    const ts = sk.filter((k) => k.kind === 'transformer');
    const direct = sk.filter((k) => k.kind !== 'transformer');
    if (ts.length === 0) {
      // a supply with no transformer feeds the site's own children
      const kids = [...direct, ...(othersUsed ? [] : others)];
      othersUsed = true;
      out.push({ key: s.id, supply: s, drawsUtility: true, transformer: null, kids });
    } else
      ts.forEach((t, i) =>
        out.push({
          key: `${s.id}/${t.id}`,
          supply: s,
          drawsUtility: i === 0,
          transformer: t,
          kids: idx.children.get(t.id) ?? [],
        }),
      );
  }
  if (!othersUsed && (supplies.length === 0 || others.length > 0))
    out.push({ key: root.id, supply: null, drawsUtility: false, transformer: null, kids: others });
  return out;
}

export function layoutOneLine(h: HierarchyResponse): OneLineModel {
  const idx = indexHierarchy(h);
  const specs = branchSpecs(idx);
  const empty: OneLineModel = {
    empty: true,
    width: 0,
    height: 0,
    branches: [],
    items: [],
    meterDeviceIds: [],
  };
  if (specs.length === 0) return empty;

  const items: OlItem[] = [];
  const branches: OlBranch[] = [];
  const meterIds: string[] = [];
  let x: number = M.pad;
  let maxH = 0;
  let right: number = M.pad;

  for (const spec of specs) {
    const inc = spec.kids.find((k) => isLiveTotal(k, idx)) ?? null;
    const drawn = spec.kids
      .filter((k) => k !== inc)
      .map((k) => build(k, idx))
      .filter((c): c is DrawNode => c !== null);
    if (!inc && drawn.length === 0 && !spec.supply && !spec.transformer) continue;

    const x0 = x;
    // left of the incomer's plate there is room for the utility column
    const minCx = x0 + (spec.drawsUtility ? M.cxU - M.pad + M.minGap : M.plateW / 2);
    const placeAll = (start: number) => {
      const its: OlItem[] = [];
      const roots: OlItem[] = [];
      let xx = start;
      for (const c of drawn) {
        const it = place(c, xx, M.busY, its);
        roots.push(it);
        xx += it.w;
      }
      return { its, roots, end: xx };
    };
    let placed = placeAll(x0);
    let cxI: number;
    if (placed.roots.length) {
      cxI = (placed.roots[0]!.cx + placed.roots[placed.roots.length - 1]!.cx) / 2;
      if (cxI < minCx) {
        const shift = minCx - cxI;
        placed = placeAll(x0 + shift);
        cxI = minCx;
      }
    } else cxI = minCx;
    const roots = placed.roots;
    const busX1 = roots.length ? Math.min(roots[0]!.cx, cxI) : cxI;
    const busX2 = roots.length ? Math.max(roots[roots.length - 1]!.cx, cxI) : cxI;
    const totalDeviceIds = inc?.deviceId ? [inc.deviceId] : roots.flatMap((r) => r.sumDeviceIds);
    if (inc?.deviceId) meterIds.push(inc.deviceId);
    for (const it of placed.its) if (it.node.deviceId) meterIds.push(it.node.deviceId);
    for (const r of roots) maxH = Math.max(maxH, r.H);
    // the incomer's plate and the voltage arrow to its right belong to the branch
    const end = Math.max(placed.end, cxI + (inc?.deviceId ? M.plateW / 2 + 40 : M.plateW / 2));
    branches.push({
      key: spec.key,
      supply: spec.supply,
      drawsUtility: spec.drawsUtility,
      transformer: spec.transformer,
      incomerDeviceId: inc?.deviceId ?? null,
      incomerName: inc?.name ?? '',
      cxU: spec.drawsUtility ? x0 + (M.cxU - M.pad) : null,
      cxI,
      busX1,
      busX2,
      roots,
      totalDeviceIds,
      x0,
      x1: end,
    });
    items.push(...placed.its);
    // the transformer's name stands to the right of its symbol
    const named = spec.transformer ? textW(spec.transformer.name, NAME_MAX) : 0;
    right = Math.max(right, end, cxI + Math.max(200, 30 + named) - M.pad);
    x = end + M.branchGap;
  }
  if (branches.length === 0) return empty;
  return {
    empty: false,
    width: Math.ceil(right + M.pad),
    height: Math.ceil(M.busY + maxH + 18),
    branches,
    items,
    meterDeviceIds: meterIds,
  };
}

export interface Box {
  id: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

const plateBox = (id: string, cx: number, y0: number): Box => ({
  id,
  x0: cx - M.plateW / 2,
  x1: cx + M.plateW / 2,
  y0,
  y1: y0 + M.plateH,
});

/**
 * Rectangles of every drawn item (leaves and groups share the slot width) and of every meter plate, incomers
 * included, for overlap tests. A plate's id is its device id.
 */
export function itemBoxes(m: OneLineModel): { items: Box[]; plates: Box[] } {
  const items = m.items.map((it) => ({
    id: it.id,
    x0: it.x0,
    x1: it.x0 + it.w,
    y0: it.y0,
    y1: it.y0 + it.H,
  }));
  const plates: Box[] = [];
  for (const b of m.branches)
    if (b.incomerDeviceId) plates.push(plateBox(b.incomerDeviceId, b.cxI, M.incomerTop));
  for (const it of m.items)
    if (it.node.deviceId) plates.push(plateBox(it.node.deviceId, it.cx, it.y0 + M.plateTop));
  return { items, plates };
}

/** Pairs of leaf slots that overlap horizontally (used by the layout test). */
export function overlappingLeaves(m: OneLineModel): [string, string][] {
  const leaves = m.items.filter((i) => i.kind === 'leaf');
  const out: [string, string][] = [];
  for (let i = 0; i < leaves.length; i += 1)
    for (let j = i + 1; j < leaves.length; j += 1) {
      const a = leaves[i]!;
      const b = leaves[j]!;
      if (a.y0 === b.y0 && a.x0 < b.x0 + b.w && b.x0 < a.x0 + a.w) out.push([a.id, b.id]);
    }
  return out;
}
