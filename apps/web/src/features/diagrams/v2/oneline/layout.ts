import {
  isNonMeteredKind,
  type HierarchyIcon,
  type HierarchyNode,
  type HierarchyResponse,
} from '@qtech-ems/contracts';
import { PLATE_MEASURES, SMALL_PLATES } from '@/design/faceplate';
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
/** The plate of the diagram: today's ('diagram') or one of the two small sizes. THE ONE place that picks it. */
export type DiagramSize = 'diagram' | 'm' | 's';
export const PLATE_SIZE: DiagramSize = 'diagram';

/**
 * How the meters of one parent wrap into more than one row when one line does not fit the card (sizes S and M):
 * 'line' (today) never wraps; 'rows' puts a bus per row, fed by one wire at the side; 'columns' puts a vertical bus down the middle with the
 * meters left and right of it. THE ONE place that picks it.
 */
export type Arrangement = 'line' | 'rows' | 'columns';
export const ARRANGEMENT: Arrangement = 'line';

/** Utility and transformer above the main meter, or (S and M, one branch) in a line at its left. */
export type HeadStyle = 'stacked' | 'beside';
export const HEAD: HeadStyle = 'stacked';

export interface LayoutFit {
  /** room of the card in px; without it every meter stands in one line */
  card?: { w: number; h: number } | null;
  arrangement?: Arrangement;
  head?: HeadStyle;
}

/** Every measure of the drawing for one size of plate, in units (1 unit = 1 px at 100 %). */
export interface Measures {
  /** width of one leaf: the plate and the space beside it */
  slot: number;
  pad: number /* outer padding */;
  busY: number /* y of the main bus */;
  breaker: number /* drop-relative y: breaker top */;
  plateTop: number /* drop-relative y of a leaf's plate */;
  plateW: number;
  plateH: number;
  incomerTop: number /* y of the incomer's plate */;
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
  /** wrapped rows: room at the left for the wire that feeds them */
  feed: number;
  /** wrapped columns: length of the wire from the vertical bus to a plate, its breaker included */
  stub: number;
  /** size of an area's name, of the status words and of the utility's and transformer's names */
  font: number;
  statusFont: number;
  srcFont: number;
  /** status under the plate (baseline below it), and beside the incomer's plate (space, baseline below middle, room) */
  statusBelow: number;
  statusBeside: number;
  statusBesideDrop: number;
  statusBesideRoom: number;
  /** breaker and voltage arrow, against their size at 'diagram' */
  symbols: number;
  /** utility symbol and name, the supply line under it, the transformer's circles and name, the main breaker */
  top: {
    utility: number;
    utilityNameY: number;
    supplyY: number;
    c1: number;
    c2: number;
    r: number;
    transformerNameY: number;
    mainBreaker: number;
  };
  /** the ring around a plate: how far outside it, and its corner */
  ring: number;
  zooms: readonly number[];
  /** "Fit" never enlarges beyond this */
  fitMax: number;
}

export const MEASURES: Record<DiagramSize, Measures> = {
  diagram: {
    slot: 252,
    pad: 8,
    busY: 350,
    breaker: 12,
    plateTop: 44,
    plateW: PLATE_MEASURES.width,
    plateH: PLATE_MEASURES.height,
    incomerTop: 156,
    edge: 4,
    groupPad: 14,
    groupMin: 0,
    groupPlateTop: 76,
    leafH: 236,
    busRel: 84,
    busRelMetered: 290,
    nameLeft: 12,
    nameTop: 50,
    nameLine: 16,
    branchGap: 24,
    feed: 12,
    stub: 26,
    font: 13,
    statusFont: 13,
    srcFont: 15,
    statusBelow: PLATE_MEASURES.statusBelow,
    statusBeside: PLATE_MEASURES.statusBeside,
    statusBesideDrop: PLATE_MEASURES.statusBesideDrop,
    statusBesideRoom: PLATE_MEASURES.width,
    symbols: 1,
    top: {
      utility: 42,
      utilityNameY: 28,
      supplyY: 50,
      c1: 76,
      c2: 92,
      r: 14,
      transformerNameY: 89,
      mainBreaker: 120,
    },
    ring: 3,
    zooms: [0.85, 1, 1.25, 1.5, 2],
    fitMax: 1.25,
  },
  m: {
    slot: SMALL_PLATES.m.width + 8,
    pad: 8,
    busY: 190,
    breaker: 7,
    plateTop: 30,
    plateW: SMALL_PLATES.m.width,
    plateH: SMALL_PLATES.m.height,
    incomerTop: 86,
    edge: 4,
    groupPad: 12,
    groupMin: 192,
    groupPlateTop: 60,
    leafH: 144,
    busRel: 61,
    busRelMetered: 182,
    nameLeft: 10,
    nameTop: 36,
    nameLine: 14,
    branchGap: 20,
    feed: 12,
    stub: 24,
    font: 12,
    statusFont: 11,
    srcFont: 14,
    statusBelow: 13,
    statusBeside: 8,
    statusBesideDrop: 4,
    statusBesideRoom: 210,
    symbols: 0.75,
    top: {
      utility: 26,
      utilityNameY: 19,
      supplyY: 31,
      c1: 43,
      c2: 52,
      r: 8,
      transformerNameY: 52,
      mainBreaker: 65,
    },
    ring: 2,
    zooms: [1, 1.25, 1.5, 2, 2.5],
    fitMax: 240 / SMALL_PLATES.m.width,
  },
  s: {
    slot: SMALL_PLATES.s.width + 6,
    pad: 8,
    busY: 172,
    breaker: 6,
    plateTop: 27,
    plateW: SMALL_PLATES.s.width,
    plateH: SMALL_PLATES.s.height,
    incomerTop: 80,
    edge: 4,
    groupPad: 10,
    groupMin: 172,
    groupPlateTop: 54,
    leafH: 125,
    busRel: 55,
    busRelMetered: 158,
    nameLeft: 9,
    nameTop: 32,
    nameLine: 13,
    branchGap: 16,
    feed: 10,
    stub: 22,
    font: 11,
    statusFont: 10,
    srcFont: 13,
    statusBelow: 12,
    statusBeside: 7,
    statusBesideDrop: 4,
    statusBesideRoom: 190,
    symbols: 0.7,
    top: {
      utility: 24,
      utilityNameY: 18,
      supplyY: 29,
      c1: 40,
      c2: 48,
      r: 8,
      transformerNameY: 48,
      mainBreaker: 61,
    },
    ring: 2,
    zooms: [1, 1.25, 1.5, 2, 2.5, 3],
    fitMax: 240 / SMALL_PLATES.s.width,
  },
};

/** The measures of the size that is picked. */
export const M = MEASURES[PLATE_SIZE];

/** Size of the words outside the plates, in units: 11 px or more at the smallest scale of 'diagram' (0.85). */
export const FONT = MEASURES.diagram.font;

/** The two looks of today's plate; all three rows are on both. */
export type PlateSize = 'full' | 'diagram';

/** Which look today's plate takes, from its width on screen in px (not from the zoom number). */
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
  /** A leaf of wrapped columns: the vertical bus at its left (dir 1) or right (dir -1) that feeds it. */
  side?: { dir: -1 | 1; spineX: number };
}

/** A line of wrapped rows or columns: a bus or the wire that feeds it. */
export interface OlWire {
  key: string;
  bus: boolean;
  d: string;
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
  size: DiagramSize;
  width: number;
  height: number;
  /** What the drawing was made from, so that the card can be laid out again at its size. */
  source: HierarchyResponse;
  arrangement: Arrangement;
  head: HeadStyle;
  /** utility and transformer stand at the left of the main meter */
  beside: boolean;
  busY: number;
  incomerTop: number;
  wires: OlWire[];
  branches: OlBranch[];
  /** Every item of every branch, depth first. */
  items: OlItem[];
  /** Device ids of every meter drawn (incomers and drops), in drawing order. */
  meterDeviceIds: string[];
}

/** Room a utility or transformer name needs beside its symbol (bold). */
const srcW = (name: string, m: Measures) => clip(name, SRC_MAX).length * m.srcFont * 0.64;

/** Width by estimate of a word in bold outside the plates. */
export const nameWidth = (s: string, font = M.font) => outsideWidth(s, font) * 1.06;

/** The longest start of `text` that fits with an ellipsis behind it. */
function cutTo(text: string, max: number, font: number): string {
  const chars = [...text];
  while (chars.length > 1 && nameWidth(`${chars.join('').trimEnd()}…`, font) > max) chars.pop();
  return `${chars.join('').trimEnd()}…`;
}

/** An area's name in one or two lines of at most `max` units, broken between words; the rest is cut. */
export function nameLines(name: string, max: number, font = M.font): string[] {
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
  arrangement: Arrangement;
  /** how many meters of a run of `n` stand side by side, for a run whose bus is at `y` */
  colsFor: (n: number, y: number) => number;
  wires: OlWire[];
}

/** One thing hanging from a bus: a meter, an area, or a run of meters wrapped into rows or columns. */
interface Part {
  w: number;
  /** puts it at x; returns where the bus reaches it: first, main and last x */
  put: (x: number) => { items: OlItem[]; first: number; main: number; last: number; H: number };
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
  busX1: 0,
  busX2: 0,
  busY: 0,
  busDeviceIds: n.deviceId ? [n.deviceId] : [],
  sumDeviceIds: sumDevices(n),
});

/** Height of `rows` rows of wrapped meters below their bus. */
function blockHeight(rows: number, arrangement: Arrangement, m: Measures): number {
  if (arrangement === 'rows') return (rows - 1) * (m.leafH + 3) + m.leafH;
  return 8 + rows * (m.plateH + m.statusBelow + 8);
}

/** A run of meters side by side, wrapped to `cols` columns, under the bus at `y`. */
function block(run: DrawNode[], cols: number, y: number, ctx: Ctx): Part {
  const { m, arrangement } = ctx;
  const rows = Math.ceil(run.length / cols);
  const H = blockHeight(rows, arrangement, m);
  const key = run[0]!.id;
  const wire = (id: string, bus: boolean, d: string) =>
    ctx.wires.push({ key: `${key}-${id}`, bus, d });
  if (arrangement === 'rows') {
    return {
      w: m.feed + cols * m.slot,
      put: (x) => {
        const feedX = x + 6;
        const pitch = m.leafH + 3;
        const items = run.map((n, i) => {
          const sx = x + m.feed + (i % cols) * m.slot;
          return leafItem(n, sx, m.slot, sx + m.slot / 2, y + Math.floor(i / cols) * pitch, m);
        });
        for (let r = 0; r < rows; r += 1) {
          const last = items[Math.min(run.length, (r + 1) * cols) - 1]!;
          wire(`b${r}`, true, `M${feedX} ${y + r * pitch}H${last.cx}`);
        }
        wire('f', false, `M${feedX} ${y}V${y + (rows - 1) * pitch}`);
        return { items, first: feedX, main: feedX, last: items[cols - 1]!.cx, H };
      },
    };
  }
  const gap = m.slot - m.plateW;
  const single = m.stub + m.plateW + gap;
  const pair = 2 * (m.stub + m.plateW) + gap;
  const spines = Math.ceil(cols / 2);
  return {
    w: Math.floor(cols / 2) * pair + (cols % 2) * single,
    put: (x) => {
      const pitch = m.plateH + m.statusBelow + 8;
      // an odd last bus has meters at its right only
      const spineX = Array.from({ length: spines }, (_, j) =>
        2 * j + 1 < cols ? x + j * pair + gap / 2 + m.plateW + m.stub : x + j * pair + gap / 2,
      );
      const lowest = spineX.map(() => y);
      const items = run.map((n, i) => {
        const col = i % cols;
        const j = Math.floor(col / 2);
        const dir: -1 | 1 = col % 2 === 0 && col + 1 < cols ? -1 : 1;
        const sx = spineX[j]!;
        const cx = sx + dir * (m.stub + m.plateW / 2);
        const top = y + 8 + Math.floor(i / cols) * pitch;
        lowest[j] = Math.max(lowest[j]!, top + m.plateH / 2);
        const it = leafItem(n, cx - m.plateW / 2, m.plateW, cx, top - m.plateTop, m);
        it.side = { dir, spineX: sx };
        return it;
      });
      spineX.forEach((sx, j) => wire(`s${j}`, true, `M${sx} ${y}V${lowest[j]!}`));
      if (spines > 1) wire('t', true, `M${spineX[0]!} ${y}H${spineX[spines - 1]!}`);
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
function parts(nodes: DrawNode[], y: number, ctx: Ctx): Part[] {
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
    if (cols < run.length) out.push(block(run, cols, y, ctx));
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

/** An area whose bus hangs from the one at `y0`; the first item it puts is its own. */
function group(n: DrawNode, y0: number, ctx: Ctx): { w: number; put: (x: number) => OlItem[] } {
  const { m } = ctx;
  // an area with its own meter needs room for that plate above its bus
  const rel = n.deviceId ? m.busRelMetered : m.busRel;
  const kids = parts(n.children, y0 + rel, ctx);
  const inner = kids.reduce((a, c) => a + c.w, 0);
  const w = Math.max(m.groupMin, inner + 2 * m.groupPad);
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
        cx = Math.min(Math.max(cx, xLeft + half), xLeft + w - half);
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

/** Room at the left of the main meter for the utility and the transformer in a line: two names and the breaker. */
export const BESIDE_ROOM = 232;

function arrange(
  h: HierarchyResponse,
  size: DiagramSize,
  arrangement: Arrangement,
  head: HeadStyle,
  colsFor: Ctx['colsFor'],
): OneLineModel {
  const m = MEASURES[size];
  const idx = indexHierarchy(h);
  const specs = branchSpecs(idx);
  // one branch only: two branches need the line of the utility across them
  const beside =
    head === 'beside' && size !== 'diagram' && specs.length === 1 && !!specs[0]!.supply;
  const incomerTop = beside ? 6 : m.incomerTop;
  const busY = beside ? incomerTop + m.plateH + 12 : m.busY;
  const empty: OneLineModel = {
    empty: true,
    size,
    source: h,
    arrangement,
    head,
    beside,
    busY,
    incomerTop,
    wires: [],
    width: 0,
    height: 0,
    branches: [],
    items: [],
    meterDeviceIds: [],
  };
  if (specs.length === 0) return empty;

  const items: OlItem[] = [];
  let wires: OlWire[] = [];
  const branches: OlBranch[] = [];
  const meterIds: string[] = [];
  let x: number = m.pad;
  let maxH = 0;
  let right: number = m.pad;

  for (const spec of specs) {
    const inc = spec.kids.find((k) => isLiveTotal(k, idx)) ?? null;
    const drawn = spec.kids
      .filter((k) => k !== inc)
      .map((k) => build(k, idx))
      .filter((c): c is DrawNode => c !== null);
    if (!inc && drawn.length === 0 && !spec.supply && !spec.transformer) continue;

    const x0 = x;
    const minCx = x0 + m.plateW / 2 + m.edge + (beside ? BESIDE_ROOM : 0);
    const placeAll = (start: number) => {
      const ctx: Ctx = { m, arrangement, colsFor, wires: [] };
      let xx = start;
      const placed = parts(drawn, busY, ctx).map((p) => {
        const r = p.put(xx);
        xx += p.w;
        return r;
      });
      const its = placed.flatMap((r) => r.items);
      return {
        its,
        placed,
        roots: placed.flatMap((r) => childrenOf(r.items)),
        wires: ctx.wires,
        end: xx,
      };
    };
    let all = placeAll(x0);
    let cxI: number;
    if (all.placed.length) {
      cxI = (all.placed[0]!.first + all.placed[all.placed.length - 1]!.last) / 2;
      if (cxI < minCx) {
        const shift = minCx - cxI;
        all = placeAll(x0 + shift);
        cxI = minCx;
      }
    } else cxI = minCx;
    const { roots, placed } = all;
    const busX1 = placed.length ? Math.min(placed[0]!.first, cxI) : cxI;
    const busX2 = placed.length ? Math.max(placed[placed.length - 1]!.last, cxI) : cxI;
    const totalDeviceIds = inc?.deviceId ? [inc.deviceId] : roots.flatMap((r) => r.sumDeviceIds);
    if (inc?.deviceId) meterIds.push(inc.deviceId);
    for (const it of all.its) if (it.node.deviceId) meterIds.push(it.node.deviceId);
    for (const r of placed) maxH = Math.max(maxH, r.H);
    // beside the incomer's plate: the voltage arrow and the status
    const end = Math.max(
      all.end,
      cxI + m.plateW / 2 + (inc?.deviceId ? m.statusBeside + m.statusBesideRoom : 0),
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
    items.push(...all.its);
    wires = wires.concat(all.wires);
    // the transformer's name stands to the right of its symbol
    const named = spec.transformer && !beside ? srcW(spec.transformer.name, m) : 0;
    right = Math.max(right, end, cxI + m.top.r + 16 + named);
    x = end + m.branchGap;
  }
  if (branches.length === 0) return empty;
  for (const b of branches) {
    if (!b.drawsUtility || !b.supply) continue;
    const fed = branches.filter((o) => o.supply?.id === b.supply!.id).map((o) => o.cxI);
    b.cxU = (Math.min(...fed) + Math.max(...fed)) / 2;
    if (!beside) right = Math.max(right, b.cxU + m.top.utility / 2 + 9 + srcW(b.supply.name, m));
  }
  return {
    ...empty,
    empty: false,
    width: Math.ceil(right + m.pad),
    height: Math.ceil(busY + maxH + m.pad),
    wires,
    branches,
    items,
    meterDeviceIds: meterIds,
  };
}

/**
 * The drawing of a hierarchy. With the room of a card (sizes S and M) the meters wrap as far as it takes to show
 * the whole plant: the fewest rows that fit it; where no number of rows alike fits, each run as narrow as the
 * height allows; where nothing fits, what is nearest to fitting (and the card scrolls). Never smaller.
 */
export function layoutOneLine(
  h: HierarchyResponse,
  size: DiagramSize = PLATE_SIZE,
  fit: LayoutFit = {},
): OneLineModel {
  const { card, arrangement = ARRANGEMENT, head = HEAD } = fit;
  const one = arrange(h, size, arrangement, head, (n) => n);
  if (!card || size === 'diagram' || arrangement === 'line' || one.empty) return one;
  const fits = (o: OneLineModel) => o.width <= card.w && o.height <= card.h;
  if (fits(one)) return one;
  const over = (o: OneLineModel) => Math.max(o.width / card.w, o.height / card.h);
  let best = one;
  const better = (o: OneLineModel) => {
    if (over(o) < over(best)) best = o;
  };
  for (let rows = 2; rows <= one.meterDeviceIds.length; rows += 1) {
    const o = arrange(h, size, arrangement, head, (n) => Math.ceil(n / rows));
    if (fits(o)) return o;
    better(o);
    if (o.height > card.h) break;
  }
  const m = MEASURES[size];
  const narrow = arrange(h, size, arrangement, head, (n, y) => {
    for (let cols = 1; cols < n; cols += 1)
      if (y + blockHeight(Math.ceil(n / cols), arrangement, m) + m.pad <= card.h) return cols;
    return n;
  });
  if (fits(narrow)) return narrow;
  better(narrow);
  return best;
}

export interface Box {
  id: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** An area's name as drawn: its lines, where they start, and the room up to the right edge of the area's slot. */
export function areaName(
  it: OlItem,
  m: Measures = M,
): { x: number; y: number; max: number; lines: string[] } {
  const x = it.cx + m.nameLeft;
  const max = it.x0 + it.w - m.edge - x;
  return { x, y: it.y0 + m.nameTop, max, lines: nameLines(it.node.name, max, m.font) };
}

/** Drop-relative y of an item's plate. */
export const plateTopOf = (it: OlItem, m: Measures = M): number =>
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
