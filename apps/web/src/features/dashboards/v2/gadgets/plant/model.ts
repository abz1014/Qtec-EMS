/**
 * Pure models of the plant gadgets (D2). Nothing here reads the network or the DOM.
 *
 * Data rules: an empty selection is the site total; an ancestor and its descendant are never summed (node
 * totals come from the energy planner, which already treats a Total meter as a reference); retired meters
 * are never counted: the real API keeps retired meter nodes with their own totals (only the fixture drops
 * them), so the tree comes from the shared `makeNodeLayout` with the hierarchy's retired set. Supply and
 * transformer nodes are looked through, per child. A second live Total under one parent is dropped here with an
 * `isIncomer` filter, pending a contracts fix (tracked separately).
 * A missing value stays null: it is never drawn or summed as zero.
 */
import {
  combineCoverage,
  isIncomplete,
  makeNodeLayout,
  planBalance,
  siteParts,
  startOfSiteDay,
  type MeterCoverage,
  type NodeEnergy,
  type NodeEnergyNode,
  type TrendPoint,
} from '@qtech-ems/contracts';
import { alignEnergy, sumBuckets, totalOf, toKw } from '@/features/dashboards/gadgets/model';
import { isCountedAd3, type CountableAlarm } from '@/shared/alarms/counts';
import type { Energy } from '@/shared/api/types';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const p2 = (n: number) => String(n).padStart(2, '0');

/** "03 Dec" (mockup `dateShort`), in site time. */
export function dateShort(ts: number): string {
  const p = siteParts(ts);
  return `${p2(p.d)} ${MON[p.m]}`;
}
/** "Wed 03 Dec" (mockup day label of the ranking by day), in site time. */
export function dowDate(ts: number): string {
  return `${DOW[siteParts(ts).wd]} ${dateShort(ts)}`;
}
/** "03 Dec 2026 07:12" (mockup `dateTime`), in site time. */
export function dateTimeYear(ts: number): string {
  const p = siteParts(ts);
  const min = Math.floor((((ts % HOUR) + HOUR) % HOUR) / 60_000);
  return `${p2(p.d)} ${MON[p.m]} ${p.y} ${p2(p.h)}:${p2(min)}`;
}
export const hourLabel = (h: number) => `${p2(h)}:00`;
export const HOUR_LABELS = Array.from({ length: 24 }, (_, h) => hourLabel(h));

/* ---------- node tree ---------- */

export interface NodeIndex {
  byId: Map<string, NodeEnergyNode>;
  kids: Map<string, NodeEnergyNode[]>;
  root: NodeEnergyNode | null;
}

export function indexNodes(nodes: readonly NodeEnergyNode[]): NodeIndex {
  const byId = new Map<string, NodeEnergyNode>();
  const kids = new Map<string, NodeEnergyNode[]>();
  let root: NodeEnergyNode | null = null;
  for (const n of nodes) {
    byId.set(n.nodeId, n);
    if (n.parentId === null) root = n;
    else kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n]);
  }
  return { byId, kids, root };
}

const NO_RETIRED: ReadonlySet<string> = new Set();

/** The shared planner layout (supply/transformer looked through per child, retired meters never used). */
function layoutOf(ix: NodeIndex, retired: ReadonlySet<string>) {
  const like = [...ix.byId.values()].map((n) => ({
    id: n.nodeId,
    parentId: n.parentId,
    kind: n.kind,
    deviceId: n.deviceId,
    isTotal: n.isTotal,
  }));
  return makeNodeLayout(like, retired);
}

/**
 * The contributing nodes below `id` (areas, feeders, meters): supply and transformer nodes looked through per
 * direct child, retired meters never counted, incomers (Total meters) never a contributor. This is the shared
 * `makeNodeLayout`, so the gadgets agree with the energy and balance plans.
 */
export function meteredKids(
  ix: NodeIndex,
  id: string,
  retired: ReadonlySet<string> = NO_RETIRED,
): NodeEnergyNode[] {
  const out: NodeEnergyNode[] = [];
  for (const k of layoutOf(ix, retired)(id).flat) {
    const n = ix.byId.get(k.id);
    if (n && !isIncomer(n)) out.push(n);
  }
  return out;
}

export const isIncomer = (n: NodeEnergyNode) => n.kind === 'meter' && n.isTotal;

/**
 * The meters behind a node's total and which have no data (B-2). Falls back to the node itself when an older
 * response carries no coverage: a metered node without a total is one missing meter. null = nothing metered.
 */
export function coverageOfNode(n: NodeEnergyNode): MeterCoverage | null {
  if (n.coverage !== undefined) return n.coverage;
  if (n.total === null && n.basis !== 'unmeasured')
    return { expected: 1, withData: 0, missing: [{ name: n.name, reason: null }] };
  return n.basis === 'unmeasured' ? null : { expected: 1, withData: 1, missing: [] };
}

/* ---------- 5. area ranking ---------- */

export interface RankRow {
  id: string;
  name: string;
  value: number;
  /** Position in the tree: the colour stays with the area when the rows are sorted. */
  order: number;
}

export interface AreaRanking {
  /** Ascending by energy, as the mockup draws it. */
  rows: RankRow[];
  total: number;
  /** Set when the site has total (incomer) meters and the ranking shows the whole site. */
  /** `lossKwh` / `lossPct` are null when the rows exceed the incomer: no loss is stated, never a negative one. */
  incomer: { name: string; kwh: number; lossKwh: number | null; lossPct: number | null } | null;
  /** Meters behind `total` and which have no data (B-2); null when nothing is missing or metered. */
  coverage: MeterCoverage | null;
}

export interface PickedNode {
  /** The selection id: a node id, `unassigned:<device>` or `retired:<node>`. */
  id: string;
  label: string;
  /** The devices a device pick reads (a meter node, an unassigned device); empty for an area. */
  deviceIds?: readonly string[];
}

/** What the incomer and the contributors of the whole site are, from the shared balance plan. */
export interface SiteBalance {
  /** Name of the single incomer; the site's own name when several parts measure it (planBalance `single`). */
  name: string;
  /** Energy of the incomer (every device behind it); null when one of them has no reading. */
  kwh: number | null;
  /** What the site is split into: contributors below it, incomers and retired meters left out. */
  children: NodeEnergyNode[];
}

/**
 * The incomer and the children of the whole site, from `planBalance`. Null when the site has no incomer
 * (measured as the sum of its children) or no tree. The incomer is the Total meter, or the sum of the parts
 * when several transformers each carry their own measure.
 */
export function siteBalance(
  data: NodeEnergy,
  retired: ReadonlySet<string> = NO_RETIRED,
): SiteBalance | null {
  const ix = indexNodes(data.nodes);
  if (!ix.root) return null;
  const plan = planBalance(
    data.nodes.map((n) => ({
      id: n.nodeId,
      parentId: n.parentId,
      kind: n.kind,
      deviceId: n.deviceId,
      isTotal: n.isTotal,
      name: n.name,
    })),
    ix.root.nodeId,
    { retired },
  );
  if (!plan?.incomer) return null;
  const amounts = new Map(data.devices.map((d) => [d.deviceId, d.total]));
  let kwh: number | null = 0;
  for (const id of plan.incomer.deviceIds) {
    const v = amounts.get(id);
    if (v === undefined || v === null) {
      kwh = null;
      break;
    }
    kwh += v;
  }
  const children = plan.children.flatMap((c) => {
    const n = ix.byId.get(c.nodeId);
    return n && !isIncomer(n) ? [n] : [];
  });
  return { name: plan.incomer.name, kwh, children };
}

/**
 * Areas ranked by energy. With no picks (empty selection) the rows are the children of the site, supply and
 * transformer looked through, without the incomer; with picks, one row per selected node or device. The
 * incomer line ("of Main Incomer X kWh; unmetered / losses ...") appears only for the whole-site ranking.
 */
export function rankAreas(
  data: NodeEnergy,
  picks: readonly PickedNode[] | null,
  retired: ReadonlySet<string> = NO_RETIRED,
): AreaRanking {
  const ix = indexNodes(data.nodes);
  const rows: RankRow[] = [];
  const cov: Array<MeterCoverage | null> = [];
  const add = (id: string, name: string, v: number | null, c: MeterCoverage | null = null) => {
    cov.push(c);
    if (v !== null) rows.push({ id, name, value: v, order: rows.length });
  };
  const bal = picks ? null : siteBalance(data, retired);
  if (picks) {
    for (const p of picks) {
      const n = ix.byId.get(p.id);
      if (n) add(n.nodeId, n.name, n.total, coverageOfNode(n));
      else {
        const dev = p.deviceIds?.[0] ?? p.id;
        const d = data.devices.find((x) => x.deviceId === dev);
        if (d)
          add(
            p.id,
            p.label,
            d.total,
            d.total === null
              ? { expected: 1, withData: 0, missing: [{ name: p.label, reason: null }] }
              : { expected: 1, withData: 1, missing: [] },
          );
      }
    }
  } else if (bal) for (const k of bal.children) add(k.nodeId, k.name, k.total, coverageOfNode(k));
  else if (ix.root)
    for (const k of meteredKids(ix, ix.root.nodeId, retired))
      add(k.nodeId, k.name, k.total, coverageOfNode(k));
  // the loss compares the incomer with the areas: the API's coverage of both sides decides (answers 18, 134)
  const sideCov =
    bal && ix.root && isIncomplete(ix.root.unmeteredCoverage) ? ix.root.unmeteredCoverage : null;
  const own = combineCoverage(cov);
  const coverage = isIncomplete(own) ? own : (sideCov ?? own);
  rows.sort((a, b) => a.value - b.value);
  const total = rows.reduce((s, r) => s + r.value, 0);
  let incomer: AreaRanking['incomer'] = null;
  if (bal && bal.kwh !== null) {
    // rows above the incomer (a reading missing on one side): no loss is stated rather than a negative one
    // a meter without data counts as nothing, so the loss would be inflated: none is stated then (B-2)
    const loss = isIncomplete(coverage) ? -1 : Math.round((bal.kwh - total) * 1e6) / 1e6;
    incomer = {
      name: bal.name,
      kwh: bal.kwh,
      lossKwh: loss >= 0 ? loss : null,
      lossPct: loss >= 0 && bal.kwh > 0 ? (100 * loss) / bal.kwh : null,
    };
  }
  return { rows, total, incomer, coverage: isIncomplete(coverage) ? coverage : null };
}

/* ---------- 5b. meter ranking by day ---------- */

export interface DayUnit {
  id: string;
  name: string;
  deviceIds: string[];
}

/**
 * The meters of the plant: placed, non-total meter nodes that have no meter below them, so no meter is ever
 * counted together with its own ancestor. (The incomer is a reference to the site total, not a load.)
 */
export function leafMeters(ix: NodeIndex, retired: ReadonlySet<string> = NO_RETIRED): DayUnit[] {
  const out: DayUnit[] = [];
  const seen = new Set<string>();
  const visit = (id: string, depth: number) => {
    if (depth > 12) return;
    for (const k of meteredKids(ix, id, retired)) {
      if (seen.has(k.nodeId)) continue;
      seen.add(k.nodeId);
      if (k.kind !== 'meter') visit(k.nodeId, depth + 1);
      else if (!k.deviceId) continue;
      else if (meteredKids(ix, k.nodeId, retired).length) visit(k.nodeId, depth + 1);
      else out.push({ id: k.nodeId, name: k.name, deviceIds: [k.deviceId] });
    }
  };
  if (ix.root) visit(ix.root.nodeId, 0);
  return out;
}

export interface ByDay {
  units: DayUnit[];
  days: { t: number; label: string; total: number | null }[];
  /** per[unit][day] kWh; null = no reading. */
  per: Array<Array<number | null>>;
  total: number | null;
}

/** Day buckets up to now (no future days), per unit; a unit with several devices adds them per bucket. */
export function buildByDay(
  energy: Energy | undefined,
  buckets: readonly number[],
  units: readonly DayUnit[],
  now: number,
): ByDay {
  const axis = buckets.filter((t) => t <= now);
  const per = units.map((u) =>
    sumBuckets(
      u.deviceIds.map((id) => alignEnergy(energy, id, axis)),
      axis.length,
    ),
  );
  const days = axis.map((t, i) => ({
    t,
    label: dowDate(t),
    total: totalOf(per.map((s) => s[i] ?? null)),
  }));
  return { units: [...units], days, per, total: totalOf(days.map((d) => d.total)) };
}

/* ---------- 6. heat maps ---------- */

export interface HeatModel {
  xLabels: string[];
  yLabels: string[];
  /** [day index, hour, value]; cells without a reading are left out. */
  data: [number, number, number][];
  min: number;
  max: number;
}

/** Day starts (site midnight) from the period start up to the last day that has begun. */
export function heatDays(from: number, to: number, now: number): number[] {
  const first = startOfSiteDay(from);
  const end = Math.min(to, now + HOUR);
  const out: number[] = [];
  for (let t = first; t < end; t += DAY) out.push(t);
  return out;
}

/** Lay [timestamp, value] readings out as hour of day by calendar day. Pure. */
export function heatFromPoints(
  points: ReadonlyArray<readonly [number, number | null]>,
  days: readonly number[],
): HeatModel {
  const first = days[0] ?? 0;
  const data: HeatModel['data'] = [];
  for (const [ts, v] of points) {
    if (v === null || !Number.isFinite(v)) continue;
    const di = Math.floor((startOfSiteDay(ts) - first) / DAY);
    if (di < 0 || di >= days.length) continue;
    data.push([di, siteParts(ts).h, v]);
  }
  const vals = data.map((d) => d[2]);
  return {
    xLabels: days.map(dateShort),
    yLabels: HOUR_LABELS,
    data,
    min: vals.length ? Math.min(...vals) : 0,
    max: vals.length ? Math.max(...vals) : 0,
  };
}

/** Hourly energy of a set of devices (summed per bucket), as heat map cells. */
export function energyHeat(
  energy: Energy | undefined,
  deviceIds: readonly string[],
  days: readonly number[],
  from: number,
  to: number,
  now: number,
): HeatModel {
  const buckets: number[] = [];
  const end = Math.min(to, now + HOUR);
  for (let t = from; t < end; t += HOUR) buckets.push(t);
  const values = sumBuckets(
    deviceIds.map((id) => alignEnergy(energy, id, buckets)),
    buckets.length,
  );
  return heatFromPoints(
    buckets.map((t, i) => [t, values[i] ?? null] as const),
    days,
  );
}

/** Peak demand per hour (kW): the highest reading of each hour of the site total meter. */
export function peakHeat(
  points: readonly TrendPoint[],
  unit: string | null,
  days: readonly number[],
): HeatModel {
  return heatFromPoints(
    points.map((p) => {
      const v = p.max ?? p.avg;
      return [Date.parse(p.ts), v === null ? null : toKw(v, unit)] as const;
    }),
    days,
  );
}

/** Rows of the heat map as a Date x Hour table for the CSV. */
export function heatCsvRows(m: HeatModel): Array<Array<string | number | null>> {
  const grid = new Map(m.data.map((d) => [`${d[0]}:${d[1]}`, d[2]]));
  return m.xLabels.map((x, di) => [
    x,
    ...m.yLabels.map((_, hi) => {
      const v = grid.get(`${di}:${hi}`);
      return v === undefined ? null : Math.round(v * 10) / 10;
    }),
  ]);
}

/* ---------- 7. sankey ---------- */

export interface FlowNode {
  name: string;
  /** 0 = the site (or a picked node), 1 = its areas, and so on. */
  depth: number;
  /** Name of the node it flows from; null for a top-level node. */
  from: string | null;
  loss?: boolean;
}

export interface Flow {
  nodes: FlowNode[];
  links: { source: string; target: string; value: number }[];
  /** CSV rows: from, to, kWh. */
  rows: Array<[string, string, number]>;
  inc: number | null;
  metered: number;
  loss: number | null;
  rootName: string;
  /** Picked sources with nothing to draw (no reading, or not in the tree): named, never dropped silently. */
  skipped: string[];
  /** Picked meters and unassigned devices: no tree to draw, listed with their energy under the chart. */
  devices: Array<{ label: string; kwh: number }>;
  /** Meters behind the flow and which have no data (B-2); null when nothing is missing. */
  coverage: MeterCoverage | null;
}

const LOSS = 'Unmetered / losses';

/**
 * Energy flow tree: the site (named after its incomer) feeds its areas, areas their meters. Flows come from
 * the planner's node totals, so a node's own Total meter is a reference and never an extra branch. The
 * residual leg "Unmetered / losses" is the incomer minus the metered areas. Node names must be unique for the
 * chart, so a repeated name gets " (2)". With picks (inside an area, or any chosen nodes) each selected node is
 * a top-level source and there is NO residual "Unmetered / losses" leg: that leg needs the incomer of the whole
 * site, which a partial selection does not have.
 */
export function buildFlow(
  data: NodeEnergy,
  picks: readonly PickedNode[] | null,
  retired: ReadonlySet<string> = NO_RETIRED,
): Flow {
  const ix = indexNodes(data.nodes);
  const used = new Map<string, number>();
  const unique = (name: string) => {
    const n = (used.get(name) ?? 0) + 1;
    used.set(name, n);
    return n === 1 ? name : `${name} (${n})`;
  };
  const nodes: Flow['nodes'] = [];
  const links: Flow['links'] = [];
  const rows: Flow['rows'] = [];
  const skipped: string[] = [];
  const devices: Flow['devices'] = [];
  const walk = (n: NodeEnergyNode, label: string, depth: number) => {
    if (depth > 8) return;
    for (const k of meteredKids(ix, n.nodeId, retired)) {
      if (k.total === null || k.total <= 0) continue;
      const name = unique(k.name);
      nodes.push({ name, depth: depth + 1, from: label });
      links.push({ source: label, target: name, value: k.total });
      rows.push([label, name, k.total]);
      walk(k, name, depth + 1);
    }
  };
  const cov: Array<MeterCoverage | null> = [];
  const gone = (label: string): MeterCoverage => ({
    expected: 1,
    withData: 0,
    missing: [{ name: label, reason: null }],
  });
  const coverageOut = () => {
    const c = combineCoverage(cov);
    if (isIncomplete(c)) return c;
    // the incomer side too: a low-covered incomer or feeder makes the loss a dash (answers 18, 134)
    const side = !picks && siteBalance(data, retired) ? ix.root?.unmeteredCoverage : null;
    return isIncomplete(side) ? side : null;
  };
  const empty = (rootName: string): Flow => ({
    nodes,
    links,
    rows,
    inc: null,
    metered: 0,
    loss: null,
    rootName,
    skipped,
    devices,
    coverage: coverageOut(),
  });
  const root = ix.root;
  if (picks) {
    for (const p of picks) {
      const n = ix.byId.get(p.id);
      if (n) {
        cov.push(coverageOfNode(n));
        if (n.total === null || n.total <= 0) {
          skipped.push(p.label);
          continue;
        }
        const name = unique(n.name);
        const before = links.length;
        nodes.push({ name, depth: 0, from: null });
        walk(n, name, 0);
        if (links.length === before) {
          // a meter (nothing below it) has no flow to draw: list it with its energy
          nodes.pop();
          devices.push({ label: n.name, kwh: n.total });
          rows.push(['', n.name, n.total]);
        }
        continue;
      }
      // a device pick (a meter, an unassigned device): its own energy, no tree below it
      const dev = data.devices.find((d) => d.deviceId === (p.deviceIds?.[0] ?? p.id));
      if (dev && dev.total !== null && dev.total > 0) {
        cov.push({ expected: 1, withData: 1, missing: [] });
        devices.push({ label: p.label, kwh: dev.total });
        rows.push(['', p.label, dev.total]);
      } else {
        // a device with no reading is missing; one that is not in the response at all is unknown, not a meter
        if (dev) cov.push(gone(p.label));
        skipped.push(p.label);
      }
    }
    return empty('');
  }
  if (!root) return empty('');
  const bal = siteBalance(data, retired);
  for (const k of bal ? bal.children : meteredKids(ix, root.nodeId, retired))
    cov.push(coverageOfNode(k));
  const rootName = unique(bal ? bal.name : root.name);
  nodes.push({ name: rootName, depth: 0, from: null });
  walk(root, rootName, 0);
  // what is drawn decides the residual: the incomer minus the legs that leave it
  const metered = links.filter((l) => l.source === rootName).reduce((s, l) => s + l.value, 0);
  let inc: number | null = null;
  let loss: number | null = null;
  if (bal && bal.kwh !== null) {
    inc = bal.kwh;
    const residual = Math.round((bal.kwh - metered) * 1e6) / 1e6;
    // a meter without data counts as nothing, so the remainder would be inflated: none is drawn or stated (B-2)
    if (residual >= 0 && coverageOut() === null) {
      loss = residual;
      if (residual > 0) {
        const name = unique(LOSS);
        nodes.push({ name, depth: 1, from: rootName, loss: true });
        links.push({ source: rootName, target: name, value: residual });
        rows.push([rootName, name, residual]);
      }
    }
  } else if (root.total !== null) inc = root.total;
  return {
    nodes,
    links,
    rows,
    inc,
    metered,
    loss,
    rootName,
    skipped,
    devices,
    coverage: coverageOut(),
  };
}

/* ---------- 8. status table ---------- */

export type MeterTone = 'online' | 'offline' | 'alarm';

export interface StatusRow {
  id: string;
  name: string;
  parent: string;
  state: MeterTone;
  online: boolean;
  /** Active alarms (H+M+L); null when the alarm service did not answer. */
  alarms: number | null;
  lastSeen: string | null;
  kW: number | null;
  V: number | null;
  A: number | null;
  PF: number | null;
  Hz: number | null;
  kWh: number | null;
  dq: number | null;
  /**
   * Maximize detail (DEV-014): an open communication-loss alarm on this meter. 'ok' = none, 'open' = one is open,
   * null = not known (the alarm service failed, or the list is cut short and this meter is not in it): a dash.
   */
  comm?: HealthMark;
  /** Maximize detail (DEV-014): an open stale-value alarm, as `comm`. */
  stale?: HealthMark;
}

export type HealthMark = 'ok' | 'open' | null;

/** The open system-health alarms of one meter. */
export interface MeterHealthAlarms {
  comm: boolean;
  stale: boolean;
}

/** The alarm fields the System Health mapping reads (an `AlarmV2Dto` fits). */
export interface HealthAlarmLike extends CountableAlarm {
  kind: string;
  deviceId: string | null;
}

/**
 * Open communication-loss and stale-value alarms per meter, under the AD-B3 rule the Comms page and the H/M/L
 * counters use (`isCountedAd3`): active, or cleared and not yet acknowledged; never info, suppressed or shelved.
 * Alarms with no meter are left out. Only meters that have one are in the map.
 */
export function healthAlarmsByDevice(
  items: readonly HealthAlarmLike[],
  now: number,
): Map<string, MeterHealthAlarms> {
  const out = new Map<string, MeterHealthAlarms>();
  for (const a of items) {
    if (!a.deviceId || (a.kind !== 'comm_loss' && a.kind !== 'stale')) continue;
    if (!isCountedAd3(a, now)) continue;
    const m = out.get(a.deviceId) ?? { comm: false, stale: false };
    if (a.kind === 'comm_loss') m.comm = true;
    else m.stale = true;
    out.set(a.deviceId, m);
  }
  return out;
}

type Reading = { value: number | null; quality: number } | undefined;
const good = (r: Reading): number | null =>
  r && (r.quality === 0 || r.quality === 1) && r.value !== null && Number.isFinite(r.value)
    ? r.value
    : null;

export interface StatusInput {
  devices: ReadonlyArray<{ id: string; name: string }>;
  overview: ReadonlyArray<{
    id: string;
    online: boolean;
    last_seen: string | null;
    values: Record<string, Reading>;
    today_kwh: number | null;
  }>;
  /** Today's energy per device from the shared energy service (preferred over the overview's number). */
  today?: ReadonlyMap<string, { kwh: number | null }> | undefined;
  /** pct is null while a meter is collecting (under 10 minutes of history): shown as no value, not 0 %. */
  health: ReadonlyArray<{ id: string; pct: number | null }>;
  parentOf: ReadonlyMap<string, string>;
  /** Active alarms per device; null when the alarm service failed (the column shows a dash, not 0). */
  alarmsByDevice: ReadonlyMap<string, number> | null;
  /**
   * Open comm-loss and stale alarms per device; null when the alarm service failed (the detail shows dashes).
   * `partial` = the list was cut short, so a meter that is not in it is unknown, not clear.
   */
  healthAlarms?: { byDevice: ReadonlyMap<string, MeterHealthAlarms>; partial: boolean } | null;
}

/**
 * One row per meter. Live values and today's energy are shown only while the meter answers (an offline meter
 * shows a dash, never its last value). Retired meters are not in `devices`.
 */
export function buildStatus(i: StatusInput): StatusRow[] {
  const ov = new Map(i.overview.map((o) => [o.id, o]));
  const hp = new Map(i.health.filter((h) => h.pct !== null).map((h) => [h.id, h.pct as number]));
  return i.devices.map((d) => {
    const o = ov.get(d.id);
    const online = !!o?.online;
    const alarms = i.alarmsByDevice ? (i.alarmsByDevice.get(d.id) ?? 0) : null;
    const v = o?.values ?? {};
    const phases = ['i_a', 'i_b', 'i_c'].map((k) => good(v[k]));
    const A =
      good(v['i_avg']) ??
      (phases.every((x) => x !== null)
        ? (phases as number[]).reduce((a, b) => a + b, 0) / 3
        : null);
    const live = <T>(x: T): T | null => (online ? x : null);
    const ha = i.healthAlarms ?? null;
    const mine = ha?.byDevice.get(d.id);
    const mark = (open: boolean | undefined): HealthMark =>
      !ha ? null : open ? 'open' : ha.partial ? null : 'ok';
    return {
      id: d.id,
      name: d.name,
      parent: i.parentOf.get(d.id) ?? '',
      state: !online ? 'offline' : alarms !== null && alarms > 0 ? 'alarm' : 'online',
      online,
      alarms,
      lastSeen: o?.last_seen ?? null,
      kW: live(good(v['p_total'])),
      V: live(good(v['v_ll_avg'])),
      A: live(A),
      PF: live(good(v['pf_total'])),
      Hz: live(good(v['freq'])),
      kWh: live(i.today?.get(d.id)?.kwh ?? o?.today_kwh ?? null),
      dq: hp.get(d.id) ?? null,
      comm: mark(mine?.comm),
      stale: mark(mine?.stale),
    };
  });
}

export type StatusKey =
  | 'state'
  | 'name'
  | 'parent'
  | 'seen'
  | 'kw'
  | 'v'
  | 'a'
  | 'pf'
  | 'hz'
  | 'kwh'
  | 'dq'
  | 'al'
  | 'comm'
  | 'stale';

const STATE_RANK: Record<MeterTone, number> = { alarm: 0, offline: 1, online: 2 };

const markRank = (m: HealthMark | undefined): number | null =>
  m === 'open' ? 0 : m === 'ok' ? 1 : null;

/** Sort value of a column; null sorts last in both directions. */
export function statusSortValue(r: StatusRow, k: StatusKey): string | number | null {
  switch (k) {
    case 'state':
      return STATE_RANK[r.state];
    case 'name':
      return r.name.toLowerCase();
    case 'parent':
      return r.parent.toLowerCase();
    case 'seen':
      return r.lastSeen ? Date.parse(r.lastSeen) : null;
    case 'kw':
      return r.kW;
    case 'v':
      return r.V;
    case 'a':
      return r.A;
    case 'pf':
      return r.PF;
    case 'hz':
      return r.Hz;
    case 'kwh':
      return r.kWh;
    case 'dq':
      return r.dq;
    case 'al':
      return r.alarms;
    case 'comm':
      return markRank(r.comm);
    case 'stale':
      return markRank(r.stale);
  }
}

export function sortStatus(rows: readonly StatusRow[], key: StatusKey, dir: 1 | -1): StatusRow[] {
  return [...rows].sort((a, b) => {
    const x = statusSortValue(a, key);
    const y = statusSortValue(b, key);
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return (x < y ? -1 : x > y ? 1 : 0) * dir;
  });
}

/**
 * Every meter below the picked nodes (and the picked devices themselves). For a status list, not a sum: listing
 * a meter once per row is not double counting, so an area shows all of its meters, not only its total meter.
 * `children` and `deviceOf` come from the hierarchy index.
 */
export function devicesBelow(
  picks: readonly string[],
  children: ReadonlyMap<string, ReadonlyArray<{ id: string; deviceId: string | null }>>,
  node: (id: string) => { deviceId: string | null } | undefined,
): Set<string> {
  const out = new Set<string>();
  const walk = (id: string, depth: number) => {
    const n = node(id);
    if (n?.deviceId) out.add(n.deviceId);
    if (depth > 12) return;
    for (const k of children.get(id) ?? []) walk(k.id, depth + 1);
  };
  for (const id of picks) {
    if (node(id)) walk(id, 0);
    else out.add(id); // a device id
  }
  return out;
}
