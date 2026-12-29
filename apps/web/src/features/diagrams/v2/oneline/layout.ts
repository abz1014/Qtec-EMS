import {
  isNonMeteredKind,
  type HierarchyIcon,
  type HierarchyNode,
  type HierarchyResponse,
} from '@qtech-ems/contracts';
import { PLATE_MEASURES } from '@/design/faceplate';
import { outsideWidth } from '@/design/faceplate/text';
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
  slot: 252 /* width of one leaf: the plate and 6 on each side */,
  pad: 8 /* outer padding */,
  busY: 350 /* y of the main bus */,
  breaker: 12 /* drop-relative y: breaker top */,
  plateTop: 44 /* drop-relative y of a leaf's plate */,
  plateW: PLATE_MEASURES.width,
  plateH: PLATE_MEASURES.height,
  incomerTop: 156 /* y of the incomer's plate */,
  /** Least space from a branch's left edge to its incomer's plate. */
  edge: 4,
  /** Extra room at each side of an area: two areas stand clearly further apart than two meters of one area. */
  groupPad: 14,
  groupPlateTop: 76 /* drop-relative y of an area's own plate: under the area's breaker and name */,
  leafH: 236 /* drop-relative height of a leaf: plate and the status under it */,
  busRel: 84 /* drop-relative y of a sub-bus */,
  busRelMetered: 290 /* the same under an area that has its own meter */,
  /** An area's name, right of its drop wire and under its breaker: from the wire, first baseline, next line. */
  nameLeft: 12,
  nameTop: 50,
  nameLine: 16,
  /** Free space between two branches (two transformers side by side). */
  branchGap: 24,
} as const;

/** Size of the words outside the plates, in units: 11 px or more at the smallest scale (0.85). */
export const FONT = 13;
/** The utility's and the transformer's names: a little larger. */
export const SRC_FONT = 15;

/** The two looks of a meter's plate on this diagram; all three rows are on both. */
export type PlateSize = 'full' | 'diagram';

/** Which look a plate takes, from its width on screen in px (not from the zoom number). */
export function plateSizeFor(widthPx: number): PlateSize {
  return widthPx >= 320 ? 'full' : 'diagram';
}

/** Characters of a utility's or transformer's name beside its symbol; the whole name is on the hover title. */
export const SRC_MAX = 26;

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
  children: OlItem[];
  busX1: number;
  busX2: number;
  busY: number;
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
  /** x of the utility symbol: centred over the branches its supply feeds. */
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

/** Room a utility or transformer name needs beside its symbol (bold). */
const srcW = (name: string) => clip(name, SRC_MAX).length * SRC_FONT * 0.64;

/** Width by estimate of a word in bold outside the plates. */
export const nameWidth = (s: string) => outsideWidth(s, FONT) * 1.06;

/** The longest start of `text` that fits with an ellipsis behind it. */
function cutTo(text: string, max: number): string {
  const chars = [...text];
  while (chars.length > 1 && nameWidth(`${chars.join('').trimEnd()}…`) > max) chars.pop();
  return `${chars.join('').trimEnd()}…`;
}

/** An area's name in one or two lines of at most `max` units, broken between words; the rest is cut. */
export function nameLines(name: string, max: number): string[] {
  const words = name.trim().split(/\s+/);
  let first = words[0]!;
  let n = 1;
  while (n < words.length && nameWidth(`${first} ${words[n]}`) <= max) first += ` ${words[n++]}`;
  if (nameWidth(first) > max) first = cutTo(first, max);
  const rest = words.slice(n).join(' ');
  if (!rest) return [first];
  return [first, nameWidth(rest) <= max ? rest : cutTo(rest, max)];
}

/** Shortens `text` to at most `max` characters, ending in an ellipsis when it was cut. */
export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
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
  if (n.children.length === 0) return M.slot;
  return n.children.reduce((a, c) => a + width(c), 0) + 2 * M.groupPad;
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
    children: [],
    busX1: 0,
    busX2: 0,
    busY: 0,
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
  it.H = rel + mh;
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
    const minCx = x0 + M.plateW / 2 + M.edge;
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
    // beside the incomer's plate: the voltage arrow and the status
    const end = Math.max(
      placed.end,
      cxI + M.plateW / 2 + (inc?.deviceId ? PLATE_MEASURES.statusBeside + M.plateW : 0),
    );
    branches.push({
      key: spec.key,
      supply: spec.supply,
      drawsUtility: spec.drawsUtility,
      transformer: spec.transformer,
      incomerDeviceId: inc?.deviceId ?? null,
      incomerName: inc?.name ?? '',
      cxU: null,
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
    const named = spec.transformer ? srcW(spec.transformer.name) : 0;
    right = Math.max(right, end, cxI + 30 + named);
    x = end + M.branchGap;
  }
  if (branches.length === 0) return empty;
  for (const b of branches) {
    if (!b.drawsUtility || !b.supply) continue;
    const fed = branches.filter((o) => o.supply?.id === b.supply!.id).map((o) => o.cxI);
    b.cxU = (Math.min(...fed) + Math.max(...fed)) / 2;
    right = Math.max(right, b.cxU + 30 + srcW(b.supply.name));
  }
  return {
    empty: false,
    width: Math.ceil(right + M.pad),
    height: Math.ceil(M.busY + maxH + M.pad),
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

/** An area's name as drawn: its lines, where they start, and the room up to the right edge of the area's slot. */
export function areaName(it: OlItem): { x: number; y: number; max: number; lines: string[] } {
  const x = it.cx + M.nameLeft;
  const max = it.x0 + it.w - M.edge - x;
  return { x, y: it.y0 + M.nameTop, max, lines: nameLines(it.node.name, max) };
}

/** Drop-relative y of an item's plate. */
export const plateTopOf = (it: OlItem): number =>
  it.kind === 'group' ? M.groupPlateTop : M.plateTop;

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
    if (it.node.deviceId) plates.push(plateBox(it.node.deviceId, it.cx, it.y0 + plateTopOf(it)));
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
