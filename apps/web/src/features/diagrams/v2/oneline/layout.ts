import {
  isNonMeteredKind,
  type HierarchyIcon,
  type HierarchyNode,
  type HierarchyResponse,
} from '@qtech-ems/contracts';
import { OWNER_METER, type SmallPlateSize } from '@/design/faceplate';
import { outsideWidth } from '@/design/faceplate/text';
import { indexHierarchy, type HierarchyIndex } from '@/shared/hierarchy';
import { busTitleText, NO_SUPPLY, supplyKind, supplyLines, transformerLines } from './labels';
import { BREAKER, EQUIPMENT_EDGE, EQUIPMENT_SIZE, TRANSFORMER } from './symbols';

/**
 * One-line diagram auto-layout (port of the mockup's `js/views/sld-layout.js`). Pure geometry over the
 * hierarchy, meter-agnostic: retired meters are dropped, every leaf owns one slot, a group is as wide as its
 * children and is centred on them, so two drops of the same level never overlap whatever the shape.
 *
 * Contract shape: `site -> supply -> transformer -> (incomer meter [isTotal], areas, feeders, meters)`. Supply and
 * transformer are drawn only when configured (DEV-010), one branch per transformer. Without a supply the site's
 * own incomer and children form a single branch with no utility or transformer.
 */
/** The sizes of the plate. Which one a card gets is chosen by `layoutOneLine`. */
export type DiagramSize = SmallPlateSize;

/** Supply and transformer above the main meter, or (one branch per supply) in a line at its left. */
export type HeadStyle = 'stacked' | 'beside';

/**
 * One way to draw a plant: the plate size, the head, and the most meters below each other where meters of one
 * parent wrap into columns (1: every meter stands in one line; 0: each group as narrow as the card's height allows).
 */
export interface Choice {
  size: DiagramSize;
  head: HeadStyle;
  rows: number;
}

export interface Card {
  w: number;
  h: number;
}

/** Every measure of the drawing for one size of plate, in units (1 unit = 1 px at 100 %). */
export interface Measures {
  /** width of one leaf: the plate and the space beside it */
  slot: number;
  pad: number /* outer padding */;
  breaker: number /* drop-relative y: breaker top */;
  /** scale of a breaker, and of the transformer above a main meter and the room around it */
  breakerK: number;
  headK: number;
  /** scale of the supplies' pictures: no plate is wider than the drawn tower (owner) */
  picK: number;
  /** which of the plate's sizes is drawn */
  plate: SmallPlateSize;
  /** scale of the voltage arrow beside a main meter, drawn size 26 x 26 */
  arrowK: number;
  plateTop: number /* drop-relative y of a leaf's plate */;
  plateW: number;
  plateH: number;
  /** from a main meter's plate down to the bus */
  busGap: number;
  /** Least space from a branch's left edge to its incomer's plate. */
  edge: number;
  /** Extra room at each side of an area: two areas stand clearly further apart than two meters of one area. */
  groupPad: number;
  /** An area is never narrower: its name needs room beside the wire. */
  groupMin: number;
  groupPlateTop: number /* drop-relative y of an area's own plate: under the area's breaker and name */;
  leafH: number /* drop-relative height of a leaf: plate and the status under it */;
  busRel: number /* drop-relative y of a sub-bus */;
  busRelMetered: number /* the same under an area that has its own meter */;
  /** An area's name, right of its drop wire and under its breaker: from the wire, first baseline, next line. */
  nameLeft: number;
  nameTop: number;
  nameLine: number;
  /** Free space between two branches (two transformers side by side). */
  branchGap: number;
  /** wrapped columns: length of the wire from the vertical bus to a plate, its breaker included */
  stub: number;
  /** size of an area's name, of the status words and of the utility's and transformer's names */
  font: number;
  statusFont: number;
  srcFont: number;
  /** the lines under a supply's or transformer's name, and a breaker's number */
  detailFont: number;
  detailLine: number;
  tagFont: number;
  /** status under the plate (baseline below it) */
  statusBelow: number;
  /** the ring around a plate: how far outside it, and its corner */
  ring: number;
  zooms: readonly number[];
  /** "Fit" never enlarges beyond this */
  fitMax: number;
}

/**
 * "Fit" never shrinks below this (owner: the whole plant in view, without scroll bars). It counts for the scale on
 * screen only: the size, the columns and the spreading are chosen as if 100 %, the first of `zooms`, were the least.
 */
export const FIT_MIN = 0.7;

/**
 * One plate and one scale of the pictures for every arrangement (owner): the drawn tower (88 of its box of 120) is
 * a little wider than the plate, the generator and the solar panel are clearly larger.
 */
const PLATE = {
  plate: 's',
  plateW: OWNER_METER.width,
  plateH: OWNER_METER.height,
  picK: 1.48,
} as const;

/** What the measures that hold a whole plate grew by when it went from 80 units high to the owner's meter. */
const TALLER = OWNER_METER.height - 80;

export const MEASURES: Record<DiagramSize, Measures> = {
  l: {
    ...PLATE,
    slot: 148,
    pad: 24,
    breaker: 14,
    breakerK: 0.8,
    headK: 0.9,
    arrowK: 0.85,
    plateTop: 62,
    busGap: 24,
    edge: 6,
    groupPad: 14,
    groupMin: 184,
    groupPlateTop: 88,
    leafH: 164 + TALLER,
    busRel: 88,
    busRelMetered: 196 + TALLER,
    nameLeft: 12,
    nameTop: 64,
    nameLine: 16,
    branchGap: 24,
    stub: 48,
    font: 13,
    statusFont: 12,
    srcFont: 15,
    detailFont: 13,
    detailLine: 16,
    tagFont: 13,
    statusBelow: 14,
    ring: 3,
    zooms: [1, 1.25, 1.5, 2, 2.5],
    fitMax: 1.2,
  },
  m: {
    ...PLATE,
    slot: OWNER_METER.width + 8,
    pad: 8,
    breaker: 8,
    breakerK: 0.65,
    headK: 0.8,
    arrowK: 0.75,
    plateTop: 48,
    busGap: 20,
    edge: 4,
    groupPad: 12,
    groupMin: 180,
    groupPlateTop: 72,
    leafH: 148 + TALLER,
    busRel: 72,
    busRelMetered: 178 + TALLER,
    nameLeft: 10,
    nameTop: 50,
    nameLine: 15,
    branchGap: 20,
    stub: 40,
    font: 13,
    statusFont: 11,
    srcFont: 14,
    detailFont: 12,
    detailLine: 14,
    tagFont: 11,
    statusBelow: 13,
    ring: 2,
    zooms: [1, 1.25, 1.5, 2, 2.5],
    fitMax: 1.2,
  },
  s: {
    ...PLATE,
    slot: OWNER_METER.width + 6,
    pad: 8,
    breaker: 5,
    breakerK: 0.42,
    headK: 0.55,
    arrowK: 0.7,
    plateTop: 28,
    busGap: 18,
    edge: 4,
    groupPad: 10,
    groupMin: 172,
    groupPlateTop: 55,
    leafH: 125 + TALLER,
    busRel: 55,
    busRelMetered: 160 + TALLER,
    nameLeft: 9,
    nameTop: 33,
    nameLine: 13,
    branchGap: 16,
    stub: 28,
    font: 11,
    statusFont: 10,
    srcFont: 12,
    detailFont: 11,
    detailLine: 12,
    tagFont: 10,
    statusBelow: 12,
    ring: 2,
    zooms: [1, 1.25, 1.5, 2, 2.5, 3],
    fitMax: 1.2,
  },
};

/** Size of the words outside the plates in size M, in units (1 unit is 1 px or more: the zoom never goes under 1). */
export const FONT = MEASURES.m.font;

/** Characters of a supply's or transformer's name beside its symbol; the whole name is on the hover title. */
export const SRC_MAX = 26;

export type LoadIconName = HierarchyIcon;

/** Where a text starts (or is centred): its first baseline. */
export interface Spot {
  x: number;
  y: number;
  anchor: 'start' | 'middle' | 'end';
}

/** A breaker by its centre, standing or lying, and where its number stands. */
export interface OlBreaker {
  cx: number;
  cy: number;
  lying: boolean;
  tag: Spot;
  /** widest its name may be written: up to what stands next to it */
  room: number;
}

/** What stands above (or left of) a main meter. */
export interface OlHead {
  /** only on the branch with `drawsUtility`; `cx` centre line, `y` top, `k` scale */
  picture: { cx: number; y: number; k: number } | null;
  /** the title's baseline; detail lines follow by `detailLine` */
  supplyLabel: Spot | null;
  transformer: { cx: number; cy: number; k: number; lying: boolean } | null;
  transformerLabel: Spot | null;
  breaker: OlBreaker | null;
  /** path of every wire of the head, down to the bus */
  wires: string[];
}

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
  breaker: OlBreaker;
  /** an area: the widest its name may be written, up to what it would touch */
  nameMax?: number;
  /** from the bus to the plate, or to the area's own bus; broken where the breaker stands */
  wire: string;
  busX1: number;
  busX2: number;
  busY: number;
  /** Device ids of the meters drawn below this item (leaf meters; the item's own meter only when it has none below). */
  busDeviceIds: string[];
  /** Device ids whose power adds up to this item (hierarchy resolver: an own total meter wins over its children). */
  sumDeviceIds: string[];
  /** A leaf of wrapped columns: the vertical bus at its left (dir 1) or right (dir -1) that feeds it. */
  side?: { dir: -1 | 1; spineX: number };
}

/** A bus of wrapped columns, or the one that joins two of them. */
export interface OlWire {
  key: string;
  /** the area or branch whose bus it is part of */
  owner: string;
  d: string;
}

export interface OlBranch {
  key: string;
  supply: HierarchyNode | null;
  /** True for the first branch of a supply: it carries the supply's picture. */
  drawsUtility: boolean;
  transformer: HierarchyNode | null;
  incomerDeviceId: string | null;
  incomerName: string;
  cxI: number;
  head: OlHead;
  roots: OlItem[];
  /** every item of this branch, depth first, left to right, a column downwards: the order of the tab stops */
  items: OlItem[];
  /** Device ids behind the branch total: the incomer, else the roots' sums. */
  totalDeviceIds: string[];
  x0: number;
  x1: number;
}

/** Branches that share one bus. */
export interface OlGroup {
  key: string;
  branches: OlBranch[];
  items: OlItem[];
  busX1: number;
  busX2: number;
  busLabel: Spot;
  /** when there are several buses: the transformer's name, else the supply's, or `NO_SUPPLY` for neither */
  named: string | null;
}

export interface OneLineModel {
  empty: boolean;
  size: DiagramSize;
  choice: Choice;
  /** the width it was spread over (0: not spread), so that the card's drawing can be made again */
  wide: number;
  width: number;
  height: number;
  /** What the drawing was made from, so that the card can be laid out again at its size. */
  source: HierarchyResponse;
  /** supplies and transformers stand at the left of their main meters */
  beside: boolean;
  busY: number;
  incomerTop: number;
  wires: OlWire[];
  groups: OlGroup[];
  branches: OlBranch[];
  /** Every item of every branch, depth first. */
  items: OlItem[];
  /** Device ids of every meter drawn (incomers and drops), in drawing order. */
  meterDeviceIds: string[];
}

/** Width by estimate of a word in bold outside the plates. */
export const nameWidth = (s: string, font: number = FONT) => outsideWidth(s, font) * 1.06;

/** The longest start of `text` that fits with an ellipsis behind it. */
function cutTo(text: string, max: number, font: number): string {
  const chars = [...text];
  while (chars.length > 1 && nameWidth(`${chars.join('').trimEnd()}…`, font) > max) chars.pop();
  return `${chars.join('').trimEnd()}…`;
}

/** An area's name in one or two lines of at most `max` units, broken between words; the rest is cut. */
export function nameLines(name: string, max: number, font: number = FONT): string[] {
  const words = name.trim().split(/\s+/);
  let first = words[0]!;
  let n = 1;
  while (n < words.length && nameWidth(`${first} ${words[n]}`, font) <= max)
    first += ` ${words[n++]}`;
  if (nameWidth(first, font) > max) first = cutTo(first, max, font);
  const rest = words.slice(n).join(' ');
  if (!rest) return [first];
  return [first, nameWidth(rest, font) <= max ? rest : cutTo(rest, max, font)];
}

/** A breaker's name in its room: whole, else cut behind two characters or more, else none. */
export function tagText(name: string, room: number, font: number): string {
  if (nameWidth(name, font) <= room) return name;
  const chars = [...name];
  for (let n = chars.length - 1; n >= 2; n -= 1) {
    const start = chars.slice(0, n).join('').trimEnd();
    if ([...start].length >= 2 && nameWidth(`${start}…`, font) <= room) return `${start}…`;
  }
  return '';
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

interface Ctx {
  m: Measures;
  /** how many columns a run of `n` meters stands in, for a run whose bus is at `y` */
  colsFor: (n: number, y: number) => number;
  wires: OlWire[];
  /** size L: the width of drawing the card has room for */
  wide: number;
}

/** One thing hanging from a bus: a meter, an area, or a run of meters wrapped into rows or columns. */
interface Part {
  w: number;
  /** puts it at x; returns where the bus reaches it: first, main and last x */
  put: (x: number) => { items: OlItem[]; first: number; main: number; last: number; H: number };
}

/**
 * A breaker standing on the drop at `cx` under the bus at `y0`, and the wire through it down to `end`; its name
 * ends before `right`, the right edge of its slot.
 */
function standing(cx: number, y0: number, end: number, right: number, m: Measures) {
  const h = BREAKER.h * m.breakerK;
  const top = y0 + m.breaker;
  const cy = top + h / 2;
  const tag: Spot = { x: cx + 12 * m.breakerK + 6, y: cy + m.tagFont * 0.35, anchor: 'start' };
  return {
    breaker: { cx, cy, lying: false, tag, room: right - tag.x - 2 },
    wire: `M${cx} ${y0}V${top}M${cx} ${top + h}V${end}`,
  };
}

/** The breaker of wrapped columns, lying on the wire from the vertical bus to the plate's side. */
function lyingBreaker(it: OlItem, dir: -1 | 1, spineX: number, m: Measures) {
  const cx = spineX + (dir * m.stub) / 2;
  const cy = it.y0 + m.plateTop + m.plateH / 2;
  const half = (dir * BREAKER.h * m.breakerK) / 2;
  const tag: Spot = { x: cx, y: cy - 12 * m.breakerK - 4, anchor: 'middle' };
  return {
    // between the vertical bus and the plate
    breaker: { cx, cy, lying: true, tag, room: m.stub - 4 },
    wire: `M${spineX} ${cy}H${cx - half}M${cx + half} ${cy}H${it.cx - (dir * m.plateW) / 2}`,
  };
}

const leafItem = (
  n: DrawNode,
  x0: number,
  w: number,
  cx: number,
  y0: number,
  m: Measures,
): OlItem => ({
  id: n.id,
  node: n,
  kind: 'leaf',
  x0,
  w,
  y0,
  cx,
  H: m.leafH,
  children: [],
  ...standing(cx, y0, y0 + m.plateTop, x0 + w, m),
  busX1: 0,
  busX2: 0,
  busY: 0,
  busDeviceIds: n.deviceId ? [n.deviceId] : [],
  sumDeviceIds: sumDevices(n),
});

/** Height of `rows` meters below each other, under their bus. */
const blockHeight = (rows: number, m: Measures) => 8 + rows * (m.plateH + m.statusBelow + 8);

/**
 * A run of meters wrapped into `cols` columns under the bus at `y`, the columns filled downwards and evenly. Two
 * columns share a vertical bus down the middle; an odd last column has its bus at its left.
 */
function block(run: DrawNode[], cols: number, y: number, owner: string, ctx: Ctx): Part {
  const { m } = ctx;
  const H = blockHeight(Math.ceil(run.length / cols), m);
  const key = run[0]!.id;
  const wire = (id: string, d: string) => ctx.wires.push({ key: `${key}-${id}`, owner, d });
  const gap = m.slot - m.plateW;
  const single = m.stub + m.plateW + gap;
  const pair = 2 * (m.stub + m.plateW) + gap;
  const spines = Math.ceil(cols / 2);
  return {
    w: Math.floor(cols / 2) * pair + (cols % 2) * single,
    put: (x) => {
      const pitch = m.plateH + m.statusBelow + 8;
      const spineX = Array.from({ length: spines }, (_, j) =>
        2 * j + 1 < cols ? x + j * pair + gap / 2 + m.plateW + m.stub : x + j * pair + gap / 2,
      );
      const lowest = spineX.map(() => y);
      const items: OlItem[] = [];
      for (let col = 0; col < cols; col += 1) {
        const j = Math.floor(col / 2);
        const dir: -1 | 1 = col % 2 === 0 && col + 1 < cols ? -1 : 1;
        const sx = spineX[j]!;
        const cx = sx + dir * (m.stub + m.plateW / 2);
        const count = Math.floor(run.length / cols) + (col < run.length % cols ? 1 : 0);
        for (let row = 0; row < count; row += 1) {
          const top = y + 8 + row * pitch;
          lowest[j] = Math.max(lowest[j]!, top + m.plateH / 2);
          const n = run[items.length]!;
          const it = leafItem(n, cx - m.plateW / 2, m.plateW, cx, top - m.plateTop, m);
          it.side = { dir, spineX: sx };
          Object.assign(it, lyingBreaker(it, dir, sx, m));
          items.push(it);
        }
      }
      spineX.forEach((sx, j) => wire(`s${j}`, `M${sx} ${y}V${lowest[j]!}`));
      if (spines > 1) wire('t', `M${spineX[0]!} ${y}H${spineX[spines - 1]!}`);
      return {
        items,
        first: spineX[0]!,
        main: spineX[Math.floor((spines - 1) / 2)]!,
        last: spineX[spines - 1]!,
        H,
      };
    },
  };
}

/** What hangs from the bus at `y`: the meters that stand side by side are wrapped where the card asks for it. */
function parts(nodes: DrawNode[], y: number, owner: string, ctx: Ctx): Part[] {
  const out: Part[] = [];
  let run: DrawNode[] = [];
  const single = (n: DrawNode): Part => {
    const g = n.children.length === 0 ? null : group(n, y, ctx);
    return {
      w: g ? g.w : ctx.m.slot,
      put: (x) => {
        const items = g ? g.put(x) : [leafItem(n, x, ctx.m.slot, x + ctx.m.slot / 2, y, ctx.m)];
        const it = items[0]!;
        return { items, first: it.cx, main: it.cx, last: it.cx, H: it.H };
      },
    };
  };
  const flush = () => {
    const cols = run.length > 1 ? ctx.colsFor(run.length, y) : run.length;
    if (cols < run.length) out.push(block(run, cols, y, owner, ctx));
    else out.push(...run.map(single));
    run = [];
  };
  for (const n of nodes) {
    if (n.children.length === 0) run.push(n);
    else {
      flush();
      out.push(single(n));
    }
  }
  flush();
  return out;
}

/**
 * Room for the status of an area's own meter: under its plate, at the right of the wire that runs on to the
 * area's bus (the wire never runs through the words).
 */
export const METERED_STATUS = { gap: 6, room: 118 };

/** An area whose bus hangs from the one at `y0`; the first item it puts is its own. */
function group(n: DrawNode, y0: number, ctx: Ctx): { w: number; put: (x: number) => OlItem[] } {
  const { m } = ctx;
  // an area with its own meter needs room for that plate above its bus
  const rel = n.deviceId ? m.busRelMetered : m.busRel;
  const kids = parts(n.children, y0 + rel, n.id, ctx);
  const inner = kids.reduce((a, c) => a + c.w, 0);
  const beside = n.deviceId ? METERED_STATUS.gap + METERED_STATUS.room : 0;
  const w = Math.max(m.groupMin, inner + 2 * m.groupPad, 2 * beside);
  return {
    w,
    put: (xLeft) => {
      let x = xLeft + (w - inner) / 2;
      const placed = kids.map((k) => {
        const r = k.put(x);
        x += k.w;
        return r;
      });
      const f = placed[0]!;
      const l = placed[placed.length - 1]!;
      let cx = (f.main + l.main) / 2;
      if (n.deviceId) {
        const half = m.edge + m.plateW / 2;
        cx = Math.min(Math.max(cx, xLeft + half), xLeft + w - Math.max(half, beside));
      }
      const below = leafDevices(n);
      const it: OlItem = {
        id: n.id,
        node: n,
        kind: 'group',
        x0: xLeft,
        w,
        y0,
        cx,
        H: rel + Math.max(...placed.map((r) => r.H)),
        ...standing(cx, y0, y0 + rel, xLeft + w, m),
        children: placed.flatMap((r) => childrenOf(r.items)),
        busX1: Math.min(f.first, cx),
        busX2: Math.max(l.last, cx),
        busY: y0 + rel,
        busDeviceIds: below.length ? below : n.deviceId ? [n.deviceId] : [],
        sumDeviceIds: sumDevices(n),
      };
      const all = placed.flatMap((r) => r.items);
      return [it, ...all];
    },
  };
}

/** The items of a part that hang from the bus itself: not what is inside an area among them. */
function childrenOf(items: OlItem[]): OlItem[] {
  const inside = new Set(items.flatMap((i) => i.children));
  return items.filter((i) => !inside.has(i));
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

/**
 * Which branches share a bus. Only the structure decides, never which meters are drawn, so that switching meters
 * off moves nothing (owner). Solar and generator join the one utility branch; two utility branches (supplies or
 * transformers) each keep their own bus, and then so does every other source. Loose meters join only where
 * that leaves one bus with no loads stored in Setup. A common bus is first, the loose meters last.
 */
function busesOf(plans: Plan[]): Plan[][] {
  const sources = plans.filter((p) => p.spec.supply);
  const loose = plans.filter((p) => !p.spec.supply);
  const utilities = sources.filter((p) => kindOf(p) === 'utility').length;
  const buses = utilities === 1 ? [sources] : sources.map((p) => [p]);
  if (!sources.length) return [loose];
  if (!loose.length) return buses;
  // a retired meter counts: the main meter alone does not
  const hasLoads = (p: Plan) => {
    const total = p.spec.kids.find((k) => k.kind === 'meter' && k.isTotal);
    return p.spec.kids.some((k) => k !== total && !isNonMeteredKind(k.kind));
  };
  return buses.length === 1 && !buses[0]!.some(hasLoads)
    ? [[...buses[0]!, ...loose]]
    : [...buses, loose];
}

/** y of the bus where nothing stands above it. */
export const BARE_BUS_Y = 12;

/** Least width of a text column of a head in a line. */
const BESIDE_COLUMN = 104;

const kindOf = (p: Pick<Plan, 'spec'>) => (p.spec.supply ? supplyKind(p.spec.supply) : null);

/** One branch before it has a place: what it holds, and how far its head reaches from the main meter's line. */
interface Plan {
  spec: BranchSpec;
  inc: HierarchyNode | null;
  drawn: DrawNode[];
  /** something stands above the bus */
  hasHead: boolean;
  left: number;
  right: number;
  /** how far the supply's picture and name reach right of the picture's centre line (stacked head) */
  supplyRight: number;
  /** branches its supply feeds */
  fed: number;
}

/** Widest line of a supply's or transformer's label. */
const labelWidth = (name: string, details: string[], m: Measures) =>
  Math.max(
    nameWidth(clip(name, SRC_MAX), m.srcFont),
    ...details.map((d) => nameWidth(d, m.detailFont)),
  );

const labelGap = (m: Measures) => (m.headK > 0.8 ? 16 : 8);

/** A supply's picture as drawn, in units. */
const pictureSize = (s: HierarchyNode, m: Measures) => {
  const { w, h } = EQUIPMENT_SIZE[supplyKind(s)];
  return { w: w * m.picK, h: h * m.picK };
};

/** Width of each column of a head in a line: picture, transformer, breaker. */
function besideColumns(spec: BranchSpec, m: Measures) {
  const col = (name: string, details: string[]) =>
    Math.max(BESIDE_COLUMN, labelWidth(name, details, m));
  const s = spec.supply;
  const t = spec.transformer;
  return {
    picture: s ? Math.max(col(s.name, supplyLines(s)), pictureSize(s, m).w) : 0,
    transformer: t ? col(t.name, transformerLines(t)) : 0,
    breaker: BREAKER.h * m.breakerK + 16,
  };
}

function planOf(spec: BranchSpec, idx: HierarchyIndex, fed: number): Omit<Plan, 'left' | 'right'> {
  const inc = spec.kids.find((k) => isLiveTotal(k, idx)) ?? null;
  const drawn = spec.kids
    .filter((k) => k !== inc)
    .map((k) => build(k, idx))
    .filter((c): c is DrawNode => c !== null);
  const hasHead = !!(spec.supply || spec.transformer || inc);
  return { spec, inc, drawn, hasHead, supplyRight: 0, fed };
}

/** How far a plan's head reaches left and right of the wire of its main meter. */
function extents(p: Omit<Plan, 'left' | 'right'>, m: Measures, beside: boolean): Plan {
  const { supply, transformer } = p.spec;
  const plate = p.inc ? m.plateW / 2 : 0;
  const arrow = p.inc ? m.plateW / 2 + 8 + 26 * m.arrowK : 0;
  const status = p.inc ? METERED_STATUS.gap + METERED_STATUS.room : 0;
  let left = plate;
  let right = Math.max(plate, arrow, status);
  let supplyRight = 0;
  if (beside) {
    if (p.hasHead) {
      const c = besideColumns(p.spec, m);
      left = plate + c.picture + c.transformer + c.breaker;
    }
  } else {
    if (supply) {
      const half = pictureSize(supply, m).w / 2;
      supplyRight = half + labelGap(m) + labelWidth(supply.name, supplyLines(supply), m);
      // a picture that several branches share stands between them, not on one
      if (p.fed === 1) {
        left = Math.max(left, half);
        right = Math.max(right, supplyRight);
      }
    }
    if (transformer) {
      const half = (TRANSFORMER.w * m.headK) / 2;
      const text = labelWidth(transformer.name, transformerLines(transformer), m);
      left = Math.max(left, half);
      right = Math.max(right, half + transformerDx(m) + text);
    }
  }
  return { ...p, left, right, supplyRight };
}

/** From a standing transformer's side to its name. */
const transformerDx = (m: Measures) => (m.headK > 0.8 ? 14 : 8);

/** Vertical measures shared by every head of a drawing. */
interface Levels {
  m: Measures;
  beside: boolean;
  /** where the pictures and transformers above the main meters end */
  baseY: number;
  incomerTop: number;
  busY: number;
}

/** A head in a line runs at the middle of the pictures: the main meter's plate is centred on it. */
const midOf = (at: Pick<Levels, 'm' | 'incomerTop'>) => at.incomerTop + at.m.plateH / 2;

const tagAbove = (cx: number, cy: number, m: Measures): Spot => ({
  x: cx,
  y: cy - 12 * m.breakerK - 4,
  anchor: 'middle',
});

/** A head in a line that ends at the main meter's left side (or at its wire, without a meter). */
function headBeside(p: Plan, cx: number, at: Levels): OlHead {
  const { m, incomerTop, busY } = at;
  const { supply, transformer } = p.spec;
  const c = besideColumns(p.spec, m);
  const edge = cx - (p.inc ? m.plateW / 2 : 0);
  const midY = midOf(at);
  const breakerCx = edge - c.breaker / 2;
  const half = (BREAKER.h * m.breakerK) / 2;
  const under = (h: number) => midY + h / 2 + 4 + m.srcFont * 0.8;
  const head: OlHead = {
    picture: null,
    supplyLabel: null,
    transformer: null,
    transformerLabel: null,
    breaker: {
      cx: breakerCx,
      cy: midY,
      lying: true,
      tag: tagAbove(breakerCx, midY, m),
      // its column, from the transformer's side to the main meter's plate
      room: c.breaker - 4,
    },
    wires: [],
  };
  let from: number | null = null;
  let x = edge - c.breaker - c.transformer - c.picture;
  if (supply) {
    const { h } = pictureSize(supply, m);
    const picCx = x + c.picture / 2;
    head.picture = { cx: picCx, y: midY - h / 2, k: m.picK };
    head.supplyLabel = { x: picCx, y: under(h), anchor: 'middle' };
    from = picCx + EQUIPMENT_EDGE[supplyKind(supply)] * m.picK;
  }
  x += c.picture;
  if (transformer) {
    const tx = x + c.transformer / 2;
    const w = (TRANSFORMER.h * m.headK) / 2;
    head.transformer = { cx: tx, cy: midY, k: m.headK, lying: true };
    head.transformerLabel = { x: tx, y: under(TRANSFORMER.w * m.headK), anchor: 'middle' };
    if (from !== null) head.wires.push(`M${from} ${midY}H${tx - w}`);
    from = tx + w;
  }
  if (from !== null) head.wires.push(`M${from} ${midY}H${breakerCx - half}`);
  head.wires.push(
    p.inc
      ? `M${breakerCx + half} ${midY}H${edge}M${cx} ${incomerTop + m.plateH}V${busY}`
      : `M${breakerCx + half} ${midY}H${cx}V${busY}`,
  );
  return head;
}

/** A head above the main meter; `fed` are the main-meter lines of the branches its supply feeds. */
function headStacked(p: Plan, cx: number, fed: number[], at: Levels): OlHead {
  const { m, baseY, incomerTop, busY } = at;
  const { supply, transformer, drawsUtility } = p.spec;
  const k = m.headK;
  const txTop = baseY - TRANSFORMER.h * k;
  const shared = fed.length > 1;
  const top = baseY + 14 * k;
  const h = BREAKER.h * m.breakerK;
  const cy = top + h / 2;
  const head: OlHead = {
    picture: null,
    supplyLabel: null,
    transformer: null,
    transformerLabel: null,
    breaker: {
      cx,
      cy,
      lying: false,
      tag: { x: cx + 12 * m.breakerK + 6, y: cy + m.tagFont * 0.35, anchor: 'start' },
      // set once every head has its place
      room: 0,
    },
    wires: [],
  };
  // the title's baseline of a block of `n` lines centred on `y`
  const first = (y: number, n: number) => y + m.srcFont * 0.35 - ((n - 1) * m.detailLine) / 2;
  if (supply && drawsUtility) {
    const size = pictureSize(supply, m);
    const picCx = (Math.min(...fed) + Math.max(...fed)) / 2;
    // all pictures end on one line; over several transformers there is a wire across between them
    const bottom = transformer ? txTop - (shared ? 26 : 16) * k : baseY;
    const y = bottom - size.h;
    head.picture = { cx: picCx, y, k: m.picK };
    head.supplyLabel = {
      x: picCx + size.w / 2 + labelGap(m),
      y: first(y + size.h / 2, 1 + supplyLines(supply).length),
      anchor: 'start',
    };
    if (transformer && shared) {
      const across = txTop - 13 * k;
      head.wires.push(
        `M${picCx} ${bottom}V${across}M${Math.min(...fed, picCx)} ${across}H${Math.max(...fed, picCx)}`,
      );
    } else if (transformer) head.wires.push(`M${cx} ${bottom}V${txTop}`);
  }
  if (transformer) {
    if (supply && shared) head.wires.push(`M${cx} ${txTop - 13 * k}V${txTop}`);
    head.transformer = { cx, cy: baseY - (TRANSFORMER.h * k) / 2, k, lying: false };
    head.transformerLabel = {
      x: cx + (TRANSFORMER.w * k) / 2 + transformerDx(m),
      y: first(head.transformer.cy, 1 + transformerLines(transformer).length),
      anchor: 'start',
    };
  }
  head.wires.push(
    p.inc
      ? `M${cx} ${baseY}V${top}M${cx} ${top + h}V${incomerTop}M${cx} ${incomerTop + m.plateH}V${busY}`
      : `M${cx} ${baseY}V${top}M${cx} ${top + h}V${busY}`,
  );
  return head;
}

const NO_HEAD: OlHead = {
  picture: null,
  supplyLabel: null,
  transformer: null,
  transformerLabel: null,
  breaker: null,
  wires: [],
};

/** The loads of a branch placed from `start`. */
function placeLoads(drawn: DrawNode[], start: number, y: number, owner: string, ctx: Ctx) {
  const own: Ctx = { ...ctx, wires: [] };
  let x = start;
  const placed = parts(drawn, y, owner, own).map((p) => {
    const r = p.put(x);
    x += p.w;
    return r;
  });
  return {
    placed,
    items: placed.flatMap((r) => r.items),
    roots: placed.flatMap((r) => childrenOf(r.items)),
    wires: own.wires,
    end: x,
  };
}

type Loads = ReturnType<typeof placeLoads>;

/** Several branches' loads as one run under their bus. */
const joined = (all: Loads[]) => ({
  placed: all.flatMap((l) => l.placed),
  items: all.flatMap((l) => l.items),
  end: Math.max(0, ...all.map((l) => l.end)),
});

/** The loads of each plan, one branch after the other from `start`. */
function placeRow(loaded: Plan[], start: number, y: number, ctx: Ctx) {
  let x = start;
  return loaded.map((p) => {
    const l = placeLoads(p.drawn, x, y, p.spec.key, ctx);
    x = l.end;
    return l;
  });
}

/**
 * Where nothing is above the bus its title stands under it: the leftmost x it must end before, being the first
 * drop with its breaker or a plate of wrapped columns, which stands high.
 */
const underTitle = (l: Pick<Loads, 'placed' | 'items'>, m: Measures) =>
  Math.min(
    l.placed[0]!.first,
    ...l.items.filter((i) => i.side).map((i) => i.cx - m.plateW / 2 + 12 * m.breakerK),
  ) -
  12 * m.breakerK;

/** One bus: its branches with their places, the loads of the one that has any, and the bus itself. */
interface Bus {
  plans: { plan: Plan; cx: number; x0: number; x1: number; loads: Loads | null }[];
  busX1: number;
  busX2: number;
  named: string | null;
  right: number;
}

/** A bus of one branch, from `x0`: the main meter over the middle of its loads. */
function ownBus(
  plan: Plan,
  x0: number,
  labelW: number,
  named: string | null,
  before: number[],
  bare: boolean,
  y: number,
  ctx: Ctx,
): Bus {
  const { m } = ctx;
  const minCx = x0 + plan.left + m.edge;
  const centre = (l: Loads) =>
    l.placed.length ? (l.placed[0]!.first + l.placed[l.placed.length - 1]!.last) / 2 : minCx;
  let loads = placeLoads(plan.drawn, x0, y, plan.spec.key, ctx);
  let cx = centre(loads);
  // the bus's title ends before the wire from above (where nothing is above: before the first load's)
  const anchor = () =>
    plan.hasHead ? cx : bare && loads.placed.length ? underTitle(loads, m) : null;
  const at = anchor();
  const shift = Math.max(0, minCx - cx, at === null ? 0 : x0 + labelW + 6 - at);
  if (shift > 0) {
    loads = placeLoads(plan.drawn, x0 + shift, y, plan.spec.key, ctx);
    cx = loads.placed.length ? centre(loads) : minCx + shift;
  }
  const a = anchor();
  const busX1 = Math.min(loads.placed[0]?.first ?? cx, cx, a === null ? cx : a - 6 - labelW);
  const busX2 = Math.max(loads.placed[loads.placed.length - 1]?.last ?? cx, cx, busX1 + labelW);
  let x1 = Math.max(loads.end, cx + plan.right, busX2);
  // the supply's picture stands over the middle of its branches; its name must end before the next one
  if (before.length === plan.fed - 1 && plan.fed > 1) {
    const fed = [...before, cx];
    x1 = Math.max(x1, (Math.min(...fed) + Math.max(...fed)) / 2 + plan.supplyRight);
  }
  return { plans: [{ plan, cx, x0, x1, loads }], busX1, busX2, named, right: x1 };
}

/**
 * A bus that several branches feed (or the only branch): sources in a row over the loads, the narrower centred
 * over the wider; the loads branch by branch.
 */
function sharedBus(
  plans: Plan[],
  labelW: number,
  named: string | null,
  bare: boolean,
  y: number,
  ctx: Ctx,
): Bus {
  const { m } = ctx;
  const loaded = plans.filter((p) => p.drawn.length);
  const sources = plans.filter((p) => p.hasHead);
  const probe = joined(placeRow(loaded, 0, y, ctx));
  const widths = loaded.flatMap((p) => parts(p.drawn, y, p.spec.key, { ...ctx, wires: [] }));
  const loadsW = widths.reduce((a, p) => a + p.w, 0);
  let cxs: number[];
  // one per entry of `loaded`
  let loads: Loads[] = [];
  let width = 0;
  let loadsAt = 0;
  // spread over a width: size L always, size M where a width is asked for
  const even = ctx.m === MEASURES.l || ctx.wide > 0;
  if (even) {
    // sources and loads stand at even columns of one width
    const n = sources.length;
    let column = 0;
    sources.forEach((p, i) => {
      if (i > 0) column = Math.max(column, sources[i - 1]!.right + p.left + 8);
    });
    // size M may move the outer sources inwards, so that a long name beside one does not stop the spreading;
    // size L, and a picture that several branches share, keep the columns exact
    const inwards = ctx.m !== MEASURES.l && sources.every((p) => p.fed === 1);
    const least = ctx.m === MEASURES.l ? 1000 : 0;
    const edge = n ? Math.max(sources[0]!.left, m.pad + labelW + 6, sources[n - 1]!.right) + 8 : 0;
    width = Math.max(least, ctx.wide, loadsW + 2 * m.pad, inwards ? 0 : n * column);
    if (n && inwards) width = Math.max(width, 2 * edge + (n - 1) * column);
    else if (n) {
      // the outer ones stay inside, and the bus's title ends before the first wire
      width = Math.max(
        width,
        2 * n * (Math.max(sources[0]!.left, m.pad + labelW + 6) + 8),
        2 * n * (sources[n - 1]!.right + 8),
      );
      // the name of a picture shared by several branches ends before the next source and the edge
      sources.forEach((p, i) => {
        if (!p.spec.drawsUtility || p.fed === 1) return;
        const next = sources[i + p.fed];
        const need = next
          ? (p.supplyRight + next.left) / ((p.fed + 1) / 2)
          : (p.supplyRight + 8) / (p.fed / 2);
        width = Math.max(width, n * need);
      });
    }
    const inset =
      inwards && n > 1
        ? Math.min(Math.max(width / (2 * n), edge), (width - (n - 1) * column) / 2)
        : width / (2 * n);
    const step = n > 1 ? (width - 2 * inset) / (n - 1) : 0;
    cxs = sources.map((_, i) => inset + i * step);
    // each column grows by half a unit of the first drop's place for a unit of width
    for (let pass = 0; loaded.length && pass < 2; pass += 1) {
      const extra = (width - loadsW) / widths.length;
      let x = extra / 2;
      loads = loaded.map((plan) => {
        const own: Ctx = { ...ctx, wires: [] };
        const placed = parts(plan.drawn, y, plan.spec.key, own).map((p) => {
          const r = p.put(x);
          x += p.w + extra;
          return r;
        });
        return {
          placed,
          items: placed.flatMap((r) => r.items),
          roots: placed.flatMap((r) => childrenOf(r.items)),
          wires: own.wires,
          end: width - m.pad,
        };
      });
      const short = bare ? m.pad + labelW + 6 - underTitle(joined(loads), m) : 0;
      if (short <= 0) break;
      width += 2 * widths.length * short;
    }
  } else {
    let at = 0;
    const rel: number[] = [];
    let end = 0;
    sources.forEach((p, i) => {
      at = i ? end + m.branchGap + p.left : p.left;
      rel.push(at);
      end = at + p.right;
      if (p.fed > 1 && !p.spec.drawsUtility) {
        const first = sources.findIndex((o) => o.spec.supply === p.spec.supply);
        if (i === first + p.fed - 1)
          end = Math.max(end, (rel[first]! + at) / 2 + sources[first]!.supplyRight);
      }
    });
    const inner = Math.max(end, probe.end);
    cxs = rel.map((x) => m.pad + (inner - end) / 2 + x);
    loadsAt = m.pad + (inner - probe.end) / 2;
    loads = placeRow(loaded, loadsAt, y, ctx);
  }
  let row = joined(loads);
  const first = row.placed[0]?.first;
  const last = row.placed[row.placed.length - 1]?.last;
  let busX1: number;
  let busX2: number;
  if (even) {
    busX1 = m.pad;
    busX2 = width - m.pad;
  } else {
    const things = [...cxs, ...(row.placed.length ? [first!, last!] : [])];
    const anchor = sources.length
      ? cxs[0]!
      : bare && row.placed.length
        ? underTitle(row, m)
        : Infinity;
    busX1 = Math.min(...things, anchor - 6 - labelW);
    busX2 = Math.max(...things, busX1 + labelW);
  }
  // a title that reaches past the left edge moves everything right
  const shift = Math.max(0, m.pad - busX1);
  if (shift > 0) {
    loads = placeRow(loaded, loadsAt + shift, y, ctx);
    row = joined(loads);
  }
  cxs = cxs.map((x) => x + shift);
  busX1 += shift;
  busX2 += shift;
  const placedPlans = plans.map((plan) => {
    const i = sources.indexOf(plan);
    const own = loads[loaded.indexOf(plan)] ?? null;
    const cx = i >= 0 ? cxs[i]! : (own?.placed[0]?.main ?? busX1);
    return {
      plan,
      cx,
      x0: cx - plan.left,
      x1: cx + plan.right,
      loads: own,
    };
  });
  // the name of a picture that several branches share ends right of their middle (spread: inside `width`)
  const shared = even
    ? []
    : sources.flatMap((p, i) =>
        p.spec.drawsUtility && p.fed > 1
          ? [(cxs[i]! + cxs[i + p.fed - 1]!) / 2 + p.supplyRight]
          : [],
      );
  const right = Math.max(
    even ? width - m.pad : busX2,
    row.end,
    // spread, a source may stand nearer to the edge than the padding, so that both margins stay the same
    ...placedPlans.map((p) => (even ? p.x1 + 8 - m.pad : p.x1)),
    ...shared,
  );
  return { plans: placedPlans, busX1, busX2, named, right };
}

/** The boxes of the straight runs of a wire's path (M, H, V). */
function runsOf(d: string): { x0: number; x1: number; y0: number; y1: number }[] {
  const out: { x0: number; x1: number; y0: number; y1: number }[] = [];
  let x = 0;
  let y = 0;
  for (const [, c, a, b] of d.matchAll(/([MHV])\s*([-\d.]+)(?:[ ,]+([-\d.]+))?/g)) {
    const nx = c === 'V' ? x : Number(a);
    const ny = c === 'V' ? Number(a) : c === 'M' ? Number(b) : y;
    if (c !== 'M')
      out.push({
        x0: Math.min(x, nx),
        x1: Math.max(x, nx),
        y0: Math.min(y, ny),
        y1: Math.max(y, ny),
      });
    x = nx;
    y = ny;
  }
  return out;
}

/**
 * How wide each area's name may be written: its own column, and beyond it the free room up to the first thing at
 * its height (a neighbour's wire, breaker, plate or bus, a bus of wrapped columns, or the drawing's edge).
 */
function nameRooms(items: OlItem[], wires: OlWire[], width: number, m: Measures) {
  const half = (BREAKER.w / 2) * m.breakerK;
  const taken = wires.flatMap((w) => runsOf(w.d));
  for (const it of items) {
    const top = it.y0 + plateTopOf(it, m);
    taken.push({
      x0: it.cx - half,
      x1: it.cx + half,
      y0: it.y0,
      y1: it.kind === 'group' ? it.busY : top,
    });
    if (it.node.deviceId)
      taken.push({
        x0: it.cx - m.plateW / 2,
        x1: it.cx + m.plateW / 2,
        y0: top,
        y1: top + m.plateH + m.statusBelow,
      });
    if (it.kind === 'group')
      taken.push({ x0: it.busX1 - 8, x1: it.busX2 + 8, y0: it.busY - 2, y1: it.busY + 2 });
  }
  for (const it of items) {
    if (it.kind !== 'group') continue;
    const x = it.cx + m.nameLeft;
    const y0 = it.y0 + m.nameTop - m.font;
    const y1 = it.y0 + m.nameTop + m.nameLine + 4;
    let end = width;
    for (const b of taken) if (b.x1 > x && b.y0 < y1 && b.y1 > y0) end = Math.min(end, b.x0);
    it.nameMax = Math.max(it.x0 + it.w - x, end - x) - m.edge;
  }
}

/** The drawing of one choice. `cardH` is used by rows 0 only, `wide` by a spread drawing with one bus. */
export function arrangeOneLine(
  h: HierarchyResponse,
  choice: Choice,
  cardH = 0,
  wide = 0,
): OneLineModel {
  const { size, head, rows } = choice;
  const m = MEASURES[size];
  const colsFor: Ctx['colsFor'] = (n, y) => {
    if (rows > 0) return Math.ceil(n / rows);
    for (let cols = 1; cols < n; cols += 1)
      if (y + blockHeight(Math.ceil(n / cols), m) + m.pad <= cardH) return cols;
    return n;
  };
  const idx = indexHierarchy(h);
  const specs = branchSpecs(idx);
  const fedBy = (s: HierarchyNode | null) => (s ? specs.filter((o) => o.supply === s).length : 1);
  const found = specs
    .map((sp) => planOf(sp, idx, fedBy(sp.supply)))
    .filter((p) => p.hasHead || p.drawn.length > 0);
  // in a line: only where every supply feeds one branch and every main meter has a supply
  const beside =
    head === 'beside' &&
    found.some((p) => p.spec.supply) &&
    found.every((p) => p.fed === 1 && (!!p.spec.supply || !p.hasHead));
  const plans = found.map((p) => extents(p, m, beside));
  // nothing above the bus (no supply, transformer or main meter anywhere): the bus starts at the top
  const bare = plans.every((p) => !p.hasHead);
  const anyMeter = plans.some((p) => p.inc);

  // the tallest picture and transformer; all of them end on one line
  const stack = Math.max(
    0,
    ...plans.map((p) => {
      const { supply, transformer } = p.spec;
      const picture = supply ? pictureSize(supply, m).h : 0;
      const tx = transformer ? 16 + TRANSFORMER.h + (p.fed > 1 ? 10 : 0) : 0;
      return picture + tx * m.headK;
    }),
  );
  const baseY = m.pad + stack;
  // in a line the pictures stand side by side around one middle
  const tallest = Math.max(
    m.plateH,
    ...plans.map((p) => (p.spec.supply ? pictureSize(p.spec.supply, m).h : 0)),
  );
  const incomerTop = beside
    ? 6 + (tallest - m.plateH) / 2
    : baseY + 26 * m.headK + BREAKER.h * m.breakerK;
  let busY = bare ? BARE_BUS_Y : incomerTop + (anyMeter ? m.plateH : 0) + m.busGap;
  if (beside)
    // every name under the line ends above the bus and its title
    for (const p of plans) {
      const { supply, transformer } = p.spec;
      const midY = midOf({ m, incomerTop });
      const names = [
        supply ? [pictureSize(supply, m).h / 2, supplyLines(supply).length] : null,
        transformer ? [(TRANSFORMER.w * m.headK) / 2, transformerLines(transformer).length] : null,
      ];
      for (const n of names)
        if (n)
          busY = Math.max(
            busY,
            midY + n[0]! + 4 + m.srcFont * 0.8 + n[1]! * m.detailLine + m.srcFont + 12,
          );
    }
  const levels: Levels = { m, beside, baseY, incomerTop, busY };
  const empty: OneLineModel = {
    empty: true,
    size,
    source: h,
    choice,
    wide,
    beside,
    busY,
    incomerTop,
    wires: [],
    width: 0,
    height: 0,
    groups: [],
    branches: [],
    items: [],
    meterDeviceIds: [],
  };
  if (plans.length === 0) return empty;

  const buses = busesOf(plans);
  const ctx: Ctx = { m, colsFor, wires: [], wide };
  const laid: Bus[] = [];
  const titleW = (named: string | null) => nameWidth(busTitleText(396, named), m.srcFont);
  let x: number = m.pad;
  // the main-meter lines a supply already has, for the picture its branches share
  const placedCx = new Map<HierarchyNode, number[]>();
  for (const bus of buses) {
    // one bus is the main bus; of several, each is named after what feeds it: on a common bus the utility first
    const main = bus.find((p) => kindOf(p) === 'utility') ?? bus[0]!;
    const { supply: s, transformer: t } = main.spec;
    // its transformer, else its supply; meters under neither have none
    const feeds = t ?? s;
    const named = buses.length === 1 ? null : feeds ? clip(feeds.name, SRC_MAX) : NO_SUPPLY;
    // a common bus comes first, so it starts at the left edge as `sharedBus` does
    if (buses.length === 1 || bus.length > 1)
      laid.push(sharedBus(bus, titleW(named), named, bare, busY, ctx));
    else {
      const before = (s && placedCx.get(s)) || [];
      const own = ownBus(main, x, titleW(named), named, before, bare, busY, ctx);
      if (s) placedCx.set(s, [...before, own.plans[0]!.cx]);
      laid.push(own);
    }
    x = laid[laid.length - 1]!.right + m.branchGap;
  }

  const cxOf = laid.flatMap((b) => b.plans);
  const groups: OlGroup[] = [];
  let wires: OlWire[] = [];
  const meterDeviceIds: string[] = [];
  let maxH = 0;
  for (const bus of laid) {
    const branches = bus.plans.map(({ plan, cx, x0, x1, loads }): OlBranch => {
      const { spec, inc } = plan;
      const fed = cxOf.filter((o) => o.plan.spec.supply === spec.supply).map((o) => o.cx);
      const roots = loads?.roots ?? [];
      return {
        key: spec.key,
        supply: spec.supply,
        drawsUtility: spec.drawsUtility,
        transformer: spec.transformer,
        incomerDeviceId: inc?.deviceId ?? null,
        incomerName: inc?.name ?? '',
        cxI: cx,
        head: !plan.hasHead
          ? NO_HEAD
          : beside
            ? headBeside(plan, cx, levels)
            : headStacked(plan, cx, spec.supply ? fed : [cx], levels),
        roots,
        items: loads?.items ?? [],
        totalDeviceIds: [],
        x0,
        x1,
      };
    });
    const items = branches.flatMap((b) => b.items);
    // without a main meter a branch's total is what hangs from its bus
    for (const b of branches)
      b.totalDeviceIds = b.incomerDeviceId
        ? [b.incomerDeviceId]
        : b.roots.flatMap((r) => r.sumDeviceIds);
    for (const b of branches) if (b.incomerDeviceId) meterDeviceIds.push(b.incomerDeviceId);
    for (const it of items) if (it.node.deviceId) meterDeviceIds.push(it.node.deviceId);
    for (const p of bus.plans) {
      for (const r of p.loads?.placed ?? []) maxH = Math.max(maxH, r.H);
      wires = wires.concat(p.loads?.wires ?? []);
    }
    groups.push({
      key: (bus.plans.find((p) => p.loads) ?? bus.plans[0]!).plan.spec.key,
      branches,
      items,
      busX1: bus.busX1,
      busX2: bus.busX2,
      // above the bus's left end, low enough to stay clear of a main meter's ring; where nothing is above the bus
      // there is room only under it
      busLabel: {
        x: bus.busX1,
        y: bare ? busY + m.srcFont * 0.8 + 4 : busY - (size === 'l' ? 7 : 5),
        anchor: 'start',
      },
      named: bus.named,
    });
  }
  const width = Math.ceil(Math.max(...laid.map((b) => b.right)) + m.pad);
  // a standing main breaker's name ends before the next main breaker and its wire
  const heads = groups
    .flatMap((g) => g.branches)
    .flatMap((b) => (b.head.breaker && !b.head.breaker.lying ? [b.head.breaker] : []))
    .sort((a, b) => a.cx - b.cx);
  heads.forEach((b, i) => {
    const next = heads[i + 1];
    b.room = (next ? next.cx - (BREAKER.w / 2) * m.breakerK : width) - b.tag.x - 2;
  });
  nameRooms(
    groups.flatMap((g) => g.items),
    wires,
    width,
    m,
  );
  return {
    ...empty,
    empty: false,
    width,
    height: Math.ceil(busY + Math.max(maxH, bare ? m.srcFont + 8 : 0) + m.pad),
    wires,
    groups,
    branches: groups.flatMap((g) => g.branches),
    items: groups.flatMap((g) => g.items),
    meterDeviceIds,
  };
}

/**
 * The size and the columns for a card (each at its smallest zoom, never smaller).
 * - L if the whole plant fits in one row of branches, else M, else S. In M and S the head stays stacked if the
 *   plant fits so, else it moves beside the main meters. Meters wrap into columns only as far as fitting needs.
 * - Nothing fits at 100 %: of all sizes, heads and row counts, the one that is shown largest ("Fit" shrinks it);
 *   that is one of size S.
 * - Against jumping while a window is resized: a better choice than the one on screen must fit with `SPARE` px
 *   left over; the one on screen is left only when it no longer fits.
 * - The only inputs are the tree, the card's outer size and the choice on screen: nothing live.
 */
export const SPARE = 24;

/** Meters standing side by side, per parent: what can wrap. */
function runs(n: readonly DrawNode[], out: number[]): number[] {
  let run = 0;
  for (const c of n) {
    if (c.children.length === 0) run += 1;
    else {
      if (run > 1) out.push(run);
      run = 0;
      runs(c.children, out);
    }
  }
  if (run > 1) out.push(run);
  return out;
}

/** The row counts that give different drawings: 1 (one line) upwards, then 0 (by the card's height). */
function rowCounts(h: HierarchyResponse): number[] {
  const idx = indexHierarchy(h);
  const all: number[] = [];
  for (const spec of branchSpecs(idx))
    runs(
      spec.kids
        .filter((k) => !isLiveTotal(k, idx))
        .map((k) => build(k, idx))
        .filter((c): c is DrawNode => c !== null),
      all,
    );
  const out: number[] = [];
  let seen: string | null = null;
  for (let rows = 1; rows <= Math.max(1, ...all); rows += 1) {
    const cols = all.map((n) => Math.ceil(n / rows)).join();
    if (cols !== seen) out.push(rows);
    seen = cols;
  }
  return all.length ? [...out, 0] : out;
}

/** The room a drawing takes at its size's smallest zoom. */
export function needs(o: OneLineModel): Card {
  const z = MEASURES[o.size].zooms[0]!;
  return { w: o.width * z, h: o.height * z };
}

/** How far a drawing has to be scrolled in a card, both ways together. */
const scrolling = (o: OneLineModel, c: Card) => {
  const n = needs(o);
  return Math.max(0, n.w - c.w) + Math.max(0, n.h - c.h);
};

const sameChoice = (a: Choice, b: Choice) =>
  a.size === b.size && a.head === b.head && a.rows === b.rows;

/** Widest drawing that is spread over a card, so that a very wide card does not pull its parts far apart. */
const WIDEST = 1600;

/** Drawings already made of a hierarchy: every step of a resize asks for the same ones. */
const made = new WeakMap<HierarchyResponse, Map<string, OneLineModel>>();

/** `arrangeOneLine`, kept while its hierarchy lives. Rows 0 follow the card's height and are made each time. */
function arranged(h: HierarchyResponse, choice: Choice, cardH = 0): OneLineModel {
  if (choice.rows === 0) return arrangeOneLine(h, choice, cardH);
  let of = made.get(h);
  if (!of) made.set(h, (of = new Map()));
  const key = `${choice.size} ${choice.head} ${choice.rows}`;
  let o = of.get(key);
  if (!o) of.set(key, (o = arrangeOneLine(h, choice)));
  return o;
}

/** The scale at which the whole of a drawing is inside a card. */
export const shownAt = (o: OneLineModel, c: Card) => Math.min(c.w / o.width, c.h / o.height);

/**
 * Of every head and row count the one shown largest in the card; on equal scale the first found. Size S only: each of
 * its measures is at most that of M and L, so neither is ever shown larger.
 */
function largest(h: HierarchyResponse, card: Card): OneLineModel {
  const counts = rowCounts(h);
  const size = 's';
  let best: OneLineModel | null = null;
  let top = 0;
  const take = (o: OneLineModel) => {
    const at = shownAt(o, card);
    if (at > top) [best, top] = [o, at];
  };
  for (const head of ['stacked', 'beside'] as const) {
    if (head === 'beside' && !arranged(h, { size, head, rows: 1 }).beside) continue;
    for (const rows of counts) {
      if (rows === 0) continue;
      const o = arranged(h, { size, head, rows });
      take(o);
      // more rows are only taller: once the height alone rules them out, stop
      if (card.h / o.height <= top) break;
    }
    // by the card's height
    if (counts.includes(0)) take(arranged(h, { size, head, rows: 0 }, card.h));
  }
  return best ?? arranged(h, { size, head: 'stacked', rows: 1 });
}

/**
 * Where nothing fits at 100 %. The choice on screen stays unless another is shown larger even in a card `SPARE` px
 * smaller: so a card that changes by a scroll bar cannot make two choices take turns. One that "Fit" cannot show
 * whole (below `FIT_MIN`) does not stay where the best one can be: the window would get a bar that it need not have.
 * Where neither can, it does not stay if it sticks out further to the right than the best one: hidden digits there
 * are worse than a bar downwards.
 */
function shrunkChoice(
  h: HierarchyResponse,
  card: Card,
  previous: Choice | null,
  best: OneLineModel,
): OneLineModel {
  if (!previous) return best;
  const prev = arranged(h, previous, card.h);
  const right = (o: OneLineModel) => Math.max(0, o.width * FIT_MIN - card.w);
  const less = { w: Math.max(1, card.w - SPARE), h: Math.max(1, card.h - SPARE) };
  // a wider one that is whole by less than the margin does not replace one with nothing hidden at the right
  const kept = right(prev) === 0 && best.width > prev.width && shownAt(best, less) < FIT_MIN;
  if (shownAt(prev, card) < FIT_MIN && shownAt(best, card) >= FIT_MIN && !kept) return best;
  if (shownAt(best, card) < FIT_MIN && right(prev) > right(best)) return best;
  // nor does the margin lead to a wider one, unless that one fits the narrower card too
  const wider = best.width > prev.width && best.width * FIT_MIN > card.w - SPARE;
  if (shownAt(best, card) < FIT_MIN && wider) return prev;
  return shownAt(prev, card) >= shownAt(best, less) ? prev : best;
}

/**
 * The drawing of a hierarchy for a card; without a card, size M in one line. `previous` is the choice on screen.
 * A drawing with one bus and one row is then spread over the card's width, at the scale it will be shown at (size
 * L, and size M with the head above and no wrapped columns). The choice is made before that, so the spreading
 * never changes it. `keep` is the width spread over on screen, for a card that has hardly changed:
 * it stays while the drawing fits, so that a scroll bar that comes and goes with the drawing cannot set up a loop.
 * `null` says that the card has moved by more than that: then, where nothing fits at 100 %, the choice is the one of
 * a fresh opening. Not given, the card counts as hardly changed.
 */
export function layoutOneLine(
  h: HierarchyResponse,
  card: Card | null = null,
  previous: Choice | null = null,
  keep?: number | null,
): OneLineModel {
  const o = chosen(h, card, previous, keep === null);
  if (!card || o.empty) return o;
  const oneRow = o.size === 'm' && o.choice.rows === 1 && !o.beside && o.groups.length === 1;
  if (o.size !== 'l' && !oneRow) return o;
  if (typeof keep === 'number') {
    const held = arrangeOneLine(h, o.choice, card.h, keep);
    if (scrolling(held, card) === 0) return held;
  }
  const m = MEASURES[o.size];
  const scale = Math.max(m.zooms[0]!, Math.min(card.w / o.width, card.h / o.height, m.fitMax));
  const wide = Math.floor(Math.min(card.w / scale, WIDEST));
  if (wide <= o.width) return o;
  const spread = arrangeOneLine(h, o.choice, card.h, wide);
  const worse =
    scrolling(spread, card) > scrolling(o, card) ||
    shownAt(spread, card) < Math.min(1, shownAt(o, card));
  return worse ? o : spread;
}

/** The choice for a card, before any spreading. Without a card or a meter: size M in one line. */
function chosen(
  h: HierarchyResponse,
  card: Card | null,
  previous: Choice | null,
  moved: boolean,
): OneLineModel {
  const plain: Choice = { size: 'm', head: 'stacked', rows: 1 };
  const one = arranged(h, plain);
  if (!card || one.empty) return one;
  const best = largest(h, card);
  // a card that moved gets no memory: a narrow drawing would else stay, too tall for a card it was not made for
  if (shownAt(best, card) < 1) return shrunkChoice(h, card, moved ? null : previous, best);
  const counts = rowCounts(h);
  const prev = previous ? arranged(h, previous, card.h) : null;
  const room = { w: card.w - SPARE, h: card.h - SPARE };
  // first pass: better than the one on screen, with room to spare; second: whatever fits
  for (const size of ['l', 'm', 's'] as const) {
    // size L is one row of branches, the head above
    for (const head of size === 'l' ? (['stacked'] as const) : (['stacked', 'beside'] as const)) {
      if (head === 'beside' && !arranged(h, { size, head, rows: 1 }).beside) continue;
      for (const rows of size === 'l' ? [1] : counts) {
        const choice = { size, head, rows };
        if (prev && sameChoice(choice, previous!) && scrolling(prev, card) === 0) return prev;
        // while the one on screen still fits, only a choice with room to spare replaces it
        const held = prev !== null && scrolling(prev, card) === 0;
        const o = arranged(h, choice, held ? room.h : card.h);
        if (scrolling(o, held ? room : card) === 0) return o;
      }
    }
  }
  return best;
}

export interface Box {
  id: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** An area's name as drawn: its lines, where they start, and the room they have (`nameRooms`). */
export function areaName(
  it: OlItem,
  m: Measures = MEASURES.m,
): { x: number; y: number; max: number; lines: string[] } {
  const x = it.cx + m.nameLeft;
  const max = it.nameMax ?? it.x0 + it.w - m.edge - x;
  return { x, y: it.y0 + m.nameTop, max, lines: nameLines(it.node.name, max, m.font) };
}

/** Drop-relative y of an item's plate. */
export const plateTopOf = (it: OlItem, m: Measures = MEASURES.m): number =>
  it.kind === 'group' ? m.groupPlateTop : m.plateTop;

const plateBox = (id: string, cx: number, y0: number, at: Measures): Box => ({
  id,
  x0: cx - at.plateW / 2,
  x1: cx + at.plateW / 2,
  y0,
  y1: y0 + at.plateH,
});

/**
 * Rectangles of every drawn item (leaves and groups share the slot width) and of every meter plate, incomers
 * included, for overlap tests. A plate's id is its device id.
 */
export function itemBoxes(m: OneLineModel): { items: Box[]; plates: Box[] } {
  const at = MEASURES[m.size];
  const items = m.items.map((it) => ({
    id: it.id,
    x0: it.x0,
    x1: it.x0 + it.w,
    y0: it.y0,
    y1: it.y0 + it.H,
  }));
  const plates: Box[] = [];
  for (const b of m.branches)
    if (b.incomerDeviceId) plates.push(plateBox(b.incomerDeviceId, b.cxI, m.incomerTop, at));
  for (const it of m.items)
    if (it.node.deviceId)
      plates.push(plateBox(it.node.deviceId, it.cx, it.y0 + plateTopOf(it, at), at));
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
