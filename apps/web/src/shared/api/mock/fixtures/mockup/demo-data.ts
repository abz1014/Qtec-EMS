/**
 * Mockup fixture: seeded deterministic port of demo-run/mockups/js/data/demo-data.js (same seed 20261203, same
 * numbers). Mock mode only. Pure: no timers, no globals; `live()` takes the tick number as an argument.
 *
 * Time convention: every timestamp is Asia/Karachi (PKT) wall-clock stored as UTC ms; ranges are [from, to).
 * Selection rules (binding): empty selection = site total meter (isTotal root); ancestor wins over its own
 * descendants; retired meters never count in any total or meter count.
 * The annual period runs Jan-Dec; the demo year 2026 is partial (data ends 03 Dec 2026 14:00 exclusive).
 */
import type {
  AlarmFilter,
  AlarmType,
  CostBin,
  CostParts,
  EnergyBin,
  Grain,
  LoadShape,
  MockupAlarm,
  MockupLive,
  MockupMeterInfo,
  MockupNode,
  MockupTariff,
  MockupTreeNode,
  MockupWeather,
  PeakBin,
  Selection,
  SelfCheckResult,
} from './types';

const DAY = 864e5;
const HR = 36e5;
/** 25 months of history: 01 Nov 2024 ... */
export const MOCKUP_START = Date.UTC(2024, 10, 1);
/** ... to 03 Dec 2026 14:00 PKT (exclusive). The fixture's frozen "now". */
export const MOCKUP_NOW = Date.UTC(2026, 11, 3, 14);
export const MOCKUP_SEED = 20261203;
export const MOCKUP_MAIN = 'm01';
export const MOCKUP_CO2_FACTOR = 0.4; // kg/kWh
const N = (MOCKUP_NOW - MOCKUP_START) / HR;

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => (n < 10 ? '0' + n : '' + n);
const dateShort = (ms: number) => {
  const d = new Date(ms);
  return pad(d.getUTCDate()) + ' ' + MON[d.getUTCMonth()];
};

function hash(a: number, b: number): number {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + MOCKUP_SEED) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}
function smooth(x: number, a: number, b: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

interface LeafDef {
  id: string;
  name: string;
  parent: string;
  icon: string;
  kw: number;
  shape: LoadShape;
  pf: number;
  offline?: boolean;
  retired?: boolean;
}

const TARIFF: MockupTariff = {
  currency: 'PKR',
  offpeakRate: 32,
  peakRate: 41,
  peakHours: [18, 22],
  mdiRatePerKw: 1250,
  fixedPerMonth: 150000,
};
const CONTRACT_MDI_KW = 1100;

/* prettier-ignore */
const LEAF_DEFS: LeafDef[] = [
  { id: 'm02', name: 'Press Line 1', parent: 'area-a', icon: 'motor', kw: 112, shape: 'shift', pf: 0.88 },
  { id: 'm03', name: 'Press Line 2', parent: 'area-a', icon: 'motor', kw: 104, shape: 'shift', pf: 0.87 },
  { id: 'm04', name: 'Compressor B1', parent: 'area-b', icon: 'process', kw: 128, shape: 'shift', pf: 0.85 },
  { id: 'm05', name: 'Extruder B2', parent: 'area-b', icon: 'process', kw: 118, shape: 'shift', pf: 0.89 },
  { id: 'm06', name: 'Cooling Fan B3', parent: 'area-b', icon: 'fan', kw: 48, shape: 'hvac', pf: 0.9, offline: true },
  { id: 'm07', name: 'HVAC Chillers', parent: 'utilities', icon: 'fan', kw: 150, shape: 'hvac', pf: 0.86 },
  { id: 'm08', name: 'Lighting', parent: 'utilities', icon: 'lighting', kw: 44, shape: 'lighting', pf: 0.95 },
  { id: 'm09', name: 'Water Pumps', parent: 'utilities', icon: 'pump', kw: 56, shape: 'pump', pf: 0.84 },
  { id: 'm10', name: 'Warehouse Lighting', parent: 'warehouse', icon: 'lighting', kw: 36, shape: 'warehouse', pf: 0.94 },
  { id: 'm11', name: 'Loading Dock', parent: 'warehouse', icon: 'building', kw: 30, shape: 'warehouse', pf: 0.92 },
  { id: 'm12', name: 'Old Boiler Feed (retired)', parent: 'utilities', icon: 'pump', kw: 0, shape: 'pump', pf: 0.85, retired: true },
];

const TYPE_LABEL: Record<AlarmType, string> = {
  voltage_ln: 'Voltage L-N',
  frequency: 'Frequency',
  power_factor: 'Power factor',
  demand_mdi: 'Demand / MDI',
  comm_loss: 'Communication loss',
  system: 'System event',
};

interface Series {
  kwh: Float64Array;
  kvar: Float64Array;
  cum: Float64Array;
  cumPk: Float64Array;
  cumKv: Float64Array;
}

function dowF(shape: LoadShape): number[] {
  return {
    shift: [0.38, 1, 1.02, 1.02, 1, 0.95, 0.72],
    hvac: [0.6, 1, 1, 1, 1, 1, 0.8],
    lighting: [0.7, 1, 1, 1, 1, 1, 0.9],
    pump: [1, 1, 1, 1, 1, 1, 1],
    warehouse: [0.2, 1, 1, 1, 1, 1, 0.6],
  }[shape];
}
function shapeVal(shape: LoadShape, hr: number, doy: number): number {
  const c = (2 * Math.PI) / 365;
  switch (shape) {
    case 'shift':
      return (
        (0.42 + 0.58 * (smooth(hr, 5.5, 8) - smooth(hr, 20, 23))) *
        (1 + 0.04 * Math.cos(c * (doy - 100)))
      );
    case 'hvac':
      return (
        (0.45 + 0.55 * Math.exp(-Math.pow((hr - 15) / 5.5, 2))) *
        (1 + 0.55 * Math.cos(c * (doy - 196)))
      );
    case 'lighting':
      return (
        (0.3 + 0.7 * (smooth(hr, 5.5, 7.5) * 0.6 + smooth(hr, 17, 19) * 0.4 + 0.0)) *
        (1 + 0.3 * Math.cos(c * (doy - 355)))
      );
    case 'pump':
      return (
        (0.85 + 0.15 * Math.sin((2 * Math.PI * (hr - 6)) / 24)) *
        (1 + 0.25 * Math.cos(c * (doy - 190)))
      );
    default:
      return (
        (0.25 + 0.75 * (smooth(hr, 7, 9) - smooth(hr, 18, 20))) *
        (1 + 0.1 * Math.cos(c * (doy - 330)))
      );
  }
}

export function createMockupData() {
  /* ---------- hierarchy ---------- */
  const nodes: Record<string, MockupNode> = {};
  function addNode(n: Omit<MockupNode, 'children'>): MockupNode {
    const full: MockupNode = { ...n, children: [] };
    nodes[full.id] = full;
    if (full.parent) nodes[full.parent]!.children.push(full.id);
    return full;
  }
  addNode({ id: 'utility', name: 'Utility 11 kV', type: 'utility', parent: null, metered: false });
  addNode({
    id: 'xfmr',
    name: 'Transformer 11/0.4 kV',
    type: 'transformer',
    parent: 'utility',
    metered: false,
  });
  addNode({
    id: MOCKUP_MAIN,
    name: 'Main Incomer',
    type: 'incomer',
    parent: 'xfmr',
    isTotal: true,
    metered: true,
    icon: 'building',
    meter: true,
  });
  addNode({ id: 'area-a', name: 'Area A', type: 'area', parent: MOCKUP_MAIN });
  addNode({ id: 'area-b', name: 'Area B', type: 'area', parent: MOCKUP_MAIN });
  addNode({ id: 'utilities', name: 'Utilities', type: 'area', parent: MOCKUP_MAIN });
  addNode({ id: 'warehouse', name: 'Warehouse', type: 'area', parent: MOCKUP_MAIN });
  LEAF_DEFS.forEach((d, i) => {
    addNode({
      id: d.id,
      name: d.name,
      type: 'meter',
      parent: d.parent,
      icon: d.icon,
      meter: true,
      metered: true,
      retired: !!d.retired,
      offline: !!d.offline,
      shape: d.shape,
      kw: d.kw,
      pf: d.pf,
      idx: i + 1,
      unit: i + 2,
      gateway: i < 5 ? 'GW-1' : 'GW-2',
    });
  });
  nodes[MOCKUP_MAIN]!.unit = 1;
  nodes[MOCKUP_MAIN]!.gateway = 'GW-1';
  nodes[MOCKUP_MAIN]!.idx = 0;
  const leaves = LEAF_DEFS.filter((d) => !d.retired).map((d) => d.id);

  const activeChildren = (id: string) => nodes[id]!.children.filter((c) => !nodes[c]!.retired);
  function leafIdsOf(id: string): string[] {
    const n = nodes[id];
    if (!n || n.retired) return [];
    if (n.type === 'meter') return [id];
    let out: string[] = [];
    activeChildren(id).forEach((c) => {
      out = out.concat(leafIdsOf(c));
    });
    return out;
  }
  function isAncestor(a: string, b: string): boolean {
    let p = nodes[b]?.parent;
    while (p) {
      if (p === a) return true;
      p = nodes[p]!.parent;
    }
    return false;
  }
  function treeOf(id: string): MockupTreeNode {
    const n = nodes[id]!;
    return {
      id: n.id,
      name: n.name,
      type: n.type,
      isTotal: !!n.isTotal,
      meter: !!n.meter,
      retired: !!n.retired,
      icon: n.icon ?? null,
      online: n.meter ? !n.offline : null,
      children: n.children.map(treeOf),
    };
  }

  /* ---------- hourly generator ---------- */
  const kwhArr: Record<string, Float64Array> = {};
  const kvarArr: Record<string, Float64Array> = {};
  const lossArr = new Float64Array(N);
  const spike = new Float64Array(N);
  const isPk = new Uint8Array(N);
  LEAF_DEFS.forEach((d) => {
    kwhArr[d.id] = new Float64Array(N);
    kvarArr[d.id] = new Float64Array(N);
  });
  for (let h = 0; h < N; h++) {
    const ms = MOCKUP_START + h * HR;
    const d = new Date(ms);
    const hr = d.getUTCHours();
    const dow = d.getUTCDay();
    const doy =
      (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) -
        Date.UTC(d.getUTCFullYear(), 0, 0)) /
      DAY;
    const dayIdx = Math.floor(h / 24);
    const growth = 1 + 0.035 * (h / 8760);
    lossArr[h] = 0.03 + 0.02 * hash(999, h);
    spike[h] = 0.02 + 0.07 * hash(31, h);
    isPk[h] = hr >= TARIFF.peakHours[0] && hr < TARIFF.peakHours[1] ? 1 : 0;
    for (let i = 0; i < LEAF_DEFS.length; i++) {
      const c = LEAF_DEFS[i]!;
      if (c.retired) continue;
      const noise = 1 + 0.1 * (hash(i + 1, h) - 0.5) + 0.06 * (hash(i + 51, dayIdx) - 0.5);
      const kw = c.kw * shapeVal(c.shape, hr, doy) * dowF(c.shape)[dow]! * growth * noise;
      kwhArr[c.id]![h] = kw;
      const pf = Math.min(
        0.99,
        Math.max(
          0.7,
          c.pf + 0.04 * Math.sin((2 * Math.PI * hr) / 24) + 0.03 * (hash(i + 90, h) - 0.5),
        ),
      );
      kvarArr[c.id]![h] = kw * Math.tan(Math.acos(pf));
    }
  }
  const zeros = () => new Float64Array(N);
  function sumArrays(list: Float64Array[]): Float64Array {
    const out = zeros();
    list.forEach((a) => {
      for (let h = 0; h < N; h++) out[h]! += a[h]!;
    });
    return out;
  }
  function mk(kwh: Float64Array, kvar: Float64Array): Series {
    const cum = new Float64Array(N + 1);
    const cumPk = new Float64Array(N + 1);
    const cumKv = new Float64Array(N + 1);
    for (let h = 0; h < N; h++) {
      cum[h + 1] = cum[h]! + kwh[h]!;
      cumPk[h + 1] = cumPk[h]! + (isPk[h] ? kwh[h]! : 0);
      cumKv[h + 1] = cumKv[h]! + kvar[h]!;
    }
    return { kwh, kvar, cum, cumPk, cumKv };
  }
  const seriesCache: Record<string, Series> = {};
  /** Hourly kWh / kvarh of one node (group = sum of non-retired children; main = leaves + 3-5 % loss). */
  function nodeSeries(id: string): Series {
    const hit = seriesCache[id];
    if (hit) return hit;
    const n = nodes[id]!;
    let kwh: Float64Array;
    let kvar: Float64Array;
    if (n.retired) {
      kwh = zeros();
      kvar = zeros();
    } else if (n.type === 'meter') {
      kwh = kwhArr[id]!;
      kvar = kvarArr[id]!;
    } else {
      const lids = leafIdsOf(id);
      kwh = sumArrays(lids.map((l) => kwhArr[l]!));
      kvar = sumArrays(lids.map((l) => kvarArr[l]!));
      if (id === MOCKUP_MAIN || id === 'xfmr' || id === 'utility') {
        for (let h = 0; h < N; h++) {
          kwh[h]! *= 1 + lossArr[h]!;
          kvar[h]! *= 1 + lossArr[h]!;
        }
      }
    }
    return (seriesCache[id] = mk(kwh, kvar));
  }

  /* ---------- selection ---------- */
  /** empty -> [main]; retired, unknown and non-metered (utility, xfmr) dropped, all dropped -> []; any id with a selected ancestor dropped; de-duplicated. */
  function resolve(sel: Selection): string[] {
    let ids: string[] = sel == null ? [] : Array.isArray(sel) ? [...sel] : [sel as string];
    if (!ids.length) return [MOCKUP_MAIN]; // empty selection = site total
    const src = ids;
    ids = src.filter(
      (id, i) =>
        nodes[id] && !nodes[id]!.retired && nodes[id]!.metered !== false && src.indexOf(id) === i,
    );
    // ids were given but none is countable (retired / unknown / non-metered): nothing selected, zero energy
    const all = ids;
    return all.filter((id) => !all.some((o) => o !== id && isAncestor(o, id)));
  }
  const aggCache: Record<string, Series> = {};
  function agg(sel: Selection): Series {
    const ids = resolve(sel);
    if (!ids.length) return (aggCache[''] ??= mk(zeros(), zeros()));
    const key = ids.slice().sort().join('|');
    const hit = aggCache[key];
    if (hit) return hit;
    if (ids.length === 1) return (aggCache[key] = nodeSeries(ids[0]!));
    const ss = ids.map(nodeSeries);
    return (aggCache[key] = mk(sumArrays(ss.map((s) => s.kwh)), sumArrays(ss.map((s) => s.kvar))));
  }

  /* ---------- bins ---------- */
  type BinGrain = Exclude<Grain, 'total'>;
  function floorTo(t: number, grain: BinGrain): number {
    const d = new Date(t);
    switch (grain) {
      case 'hour':
        return Math.floor(t / HR) * HR;
      case 'day':
        return Math.floor(t / DAY) * DAY;
      case 'week':
        return Math.floor(t / DAY) * DAY - d.getUTCDay() * DAY;
      case 'month':
        return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
      case 'year':
        return Date.UTC(d.getUTCFullYear(), 0, 1);
    }
  }
  function nextOf(t: number, grain: BinGrain): number {
    const d = new Date(t);
    switch (grain) {
      case 'hour':
        return t + HR;
      case 'day':
        return t + DAY;
      case 'week':
        return t + 7 * DAY;
      case 'month':
        return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
      case 'year':
        return Date.UTC(d.getUTCFullYear() + 1, 0, 1);
    }
  }
  function labelOf(t: number, grain: BinGrain): string {
    switch (grain) {
      case 'hour':
        return pad(new Date(t).getUTCHours()) + ':00';
      case 'day':
      case 'week':
        return dateShort(t);
      case 'month':
        return MON[new Date(t).getUTCMonth()]!;
      case 'year':
        return '' + new Date(t).getUTCFullYear();
    }
  }
  interface Bin {
    t: number;
    t0: number;
    t1: number;
    label: string;
  }
  function bins(from: number, to: number, grain?: Grain): Bin[] {
    if (!grain || grain === 'total') return [{ t: from, t0: from, t1: to, label: 'Total' }];
    const out: Bin[] = [];
    let cur = from;
    while (cur < to) {
      const s = floorTo(cur, grain);
      const e = nextOf(s, grain);
      out.push({ t: s, t0: Math.max(s, from), t1: Math.min(e, to), label: labelOf(s, grain) });
      cur = e;
    }
    return out;
  }
  const hIdx = (ms: number) => Math.max(0, Math.min(N, Math.floor((ms - MOCKUP_START) / HR)));
  function mapBins<T extends object>(
    from: number,
    to: number,
    grain: Grain | undefined,
    fn: (b: Bin, o: T, i0: number, i1: number) => void,
  ): T[] {
    return bins(from, to, grain).map((b) => {
      const o = { t: b.t, label: b.label, t0: b.t0, t1: b.t1 } as unknown as T;
      fn(b, o, hIdx(b.t0), hIdx(b.t1));
      return o;
    });
  }
  const isTotal = (g?: Grain) => g === 'total' || !g;

  /* ---------- public query functions ---------- */
  /** Energy kWh. grain 'total' (or omitted) -> number; else bins (v=null where no data yet). */
  function energy(sel: Selection, from: number, to: number, grain?: 'total'): number;
  function energy(sel: Selection, from: number, to: number, grain: BinGrain): EnergyBin[];
  function energy(sel: Selection, from: number, to: number, grain?: Grain): number | EnergyBin[] {
    const s = agg(sel);
    const r = mapBins<EnergyBin>(from, to, grain, (_b, o, i0, i1) => {
      o.v = i1 > i0 ? s.cum[i1]! - s.cum[i0]! : null;
    });
    return isTotal(grain) ? (r[0]!.v == null ? 0 : r[0]!.v) : r;
  }
  function kvarh(sel: Selection, from: number, to: number, grain?: 'total'): number;
  function kvarh(sel: Selection, from: number, to: number, grain: BinGrain): EnergyBin[];
  function kvarh(sel: Selection, from: number, to: number, grain?: Grain): number | EnergyBin[] {
    const s = agg(sel);
    const r = mapBins<EnergyBin>(from, to, grain, (_b, o, i0, i1) => {
      o.v = i1 > i0 ? s.cumKv[i1]! - s.cumKv[i0]! : null;
    });
    return isTotal(grain) ? (r[0]!.v == null ? 0 : r[0]!.v) : r;
  }
  /** Peak demand kW with its timestamp. grain 'total' -> {v, at}; else bins. */
  function peakDemand(sel: Selection, from: number, to: number, grain?: 'total'): PeakBin;
  function peakDemand(sel: Selection, from: number, to: number, grain: BinGrain): PeakBin[];
  function peakDemand(
    sel: Selection,
    from: number,
    to: number,
    grain?: Grain,
  ): PeakBin | PeakBin[] {
    const s = agg(sel);
    const r = mapBins<PeakBin>(from, to, grain, (_b, o, i0, i1) => {
      let best: number | null = null;
      let at: number | null = null;
      for (let h = i0; h < i1; h++) {
        const v = s.kwh[h]! * (1 + spike[h]!);
        if (best == null || v > best) {
          best = v;
          at = MOCKUP_START + h * HR;
        }
      }
      o.v = best;
      o.at = at;
    });
    return isTotal(grain) ? r[0]! : r;
  }
  const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  /** Cost in PKR: off-peak + peak energy + MDI charge + fixed charge. grain 'total' -> parts; else bins. */
  function cost(sel: Selection, from: number, to: number, grain?: 'total'): CostParts;
  function cost(sel: Selection, from: number, to: number, grain: BinGrain): CostBin[];
  function cost(sel: Selection, from: number, to: number, grain?: Grain): CostParts | CostBin[] {
    const s = agg(sel);
    const r = mapBins<CostBin>(from, to, grain, (b, o, i0, i1) => {
      const tot = s.cum[i1]! - s.cum[i0]!;
      const pk = s.cumPk[i1]! - s.cumPk[i0]!;
      o.offpeak = (tot - pk) * TARIFF.offpeakRate;
      o.peak = pk * TARIFF.peakRate;
      let mdi = 0;
      let fixed = 0;
      let t = b.t0;
      while (t < b.t1) {
        const d = new Date(t);
        const mEnd = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
        const e = Math.min(mEnd, b.t1);
        const frac = (e - t) / (daysIn(d.getUTCFullYear(), d.getUTCMonth()) * DAY);
        let pkKw = 0;
        const j0 = hIdx(t);
        const j1 = hIdx(e);
        for (let h = j0; h < j1; h++) {
          const v = s.kwh[h]! * (1 + spike[h]!);
          if (v > pkKw) pkKw = v;
        }
        mdi += pkKw * TARIFF.mdiRatePerKw * frac;
        fixed += TARIFF.fixedPerMonth * frac;
        t = e;
      }
      o.mdi = mdi;
      o.fixed = fixed;
      o.total = o.offpeak + o.peak + o.mdi + o.fixed;
    });
    if (isTotal(grain)) {
      const { offpeak, peak, mdi, fixed, total } = r[0]!;
      return { offpeak, peak, mdi, fixed, total };
    }
    return r;
  }
  /** tCO2e at 0.4 kg/kWh; same shape as energy(). */
  function carbon(sel: Selection, from: number, to: number, grain?: 'total'): number;
  function carbon(sel: Selection, from: number, to: number, grain: BinGrain): EnergyBin[];
  function carbon(sel: Selection, from: number, to: number, grain?: Grain): number | EnergyBin[] {
    const f = MOCKUP_CO2_FACTOR / 1000;
    if (isTotal(grain)) return energy(sel, from, to, 'total') * f;
    return energy(sel, from, to, grain as BinGrain).map((b) => ({
      ...b,
      v: b.v == null ? null : b.v * f,
    }));
  }

  /* ---------- live ---------- */
  /** Frozen demo date 03 Dec 2026 + the PKT time of day of `realNowMs` (default: the real clock). */
  function clockNow(realNowMs: number = Date.now()): number {
    const p = new Date(realNowMs + 5 * HR);
    return (
      Date.UTC(2026, 11, 3) +
      (p.getUTCHours() * 3600 + p.getUTCMinutes() * 60 + p.getUTCSeconds()) * 1000
    );
  }
  /** Live reading of one meter at tick `tickN` (the mockup advances it every 5 s). null for retired/unknown. */
  function live(meterId: string, tickN = 0, realNowMs?: number): MockupLive | null {
    const n = nodes[meterId];
    if (!n || !n.meter || n.retired) return null;
    const i = n.idx!;
    if (n.offline) {
      return {
        kW: 0,
        VLL: 0,
        VLN: [0, 0, 0],
        I: [0, 0, 0],
        PF: 0,
        Hz: 0,
        online: false,
        lastSeen: MOCKUP_NOW - 6.8 * HR,
      };
    }
    const s = nodeSeries(meterId);
    const base = s.kwh[N - 1]! * 1.04;
    const kW = base * (1 + 0.06 * (hash(i + 7, tickN) - 0.5));
    const VLN = [0, 1, 2].map(
      (p) => 230.5 + 3.2 * (hash(i * 3 + p, tickN + 400) - 0.5) - (p === 1 ? 1.2 : 0),
    );
    const VLL = ((VLN[0]! + VLN[1]! + VLN[2]!) / 3) * Math.sqrt(3);
    const PF = Math.min(
      0.99,
      Math.max(0.7, n.type === 'incomer' ? 0.9 : n.pf! + 0.02 * (hash(i + 70, tickN) - 0.5)),
    );
    const Iavg = (kW * 1000) / (Math.sqrt(3) * VLL * PF);
    const I = [0, 1, 2].map((p) => Iavg * (1 + 0.05 * (hash(i * 5 + p, tickN + 900) - 0.5) * 2));
    return {
      kW,
      VLL,
      VLN,
      I,
      PF,
      Hz: 50 + 0.08 * (hash(5, tickN) - 0.5),
      online: true,
      lastSeen: clockNow(realNowMs),
    };
  }

  /* ---------- alarms ---------- */
  const alarmList: MockupAlarm[] = [];
  (function genAlarms() {
    type Raw = Partial<MockupAlarm> & { type: AlarmType; priority: MockupAlarm['priority'] };
    const raw: Raw[] = [];
    const add = (o: Raw) => {
      o.kind = o.kind || 'alarm';
      o.typeLabel = TYPE_LABEL[o.type];
      o.meterName = o.meterId ? nodes[o.meterId]!.name : 'System';
      raw.push(o);
    };
    const NOW = MOCKUP_NOW;
    const MAIN = MOCKUP_MAIN;
    const A = (o: Raw & { time: number; message: string }) =>
      add({ value: null, limit: null, unit: '', ...o });
    /* currently active (2 H, 2 M, 2 L) */
    A({
      type: 'comm_loss',
      meterId: 'm06',
      priority: 'H',
      time: NOW - 6.8 * HR,
      active: true,
      acked: false,
      message: 'No response from meter (timeout)',
    });
    A({
      type: 'demand_mdi',
      meterId: MAIN,
      priority: 'H',
      time: NOW - 2.5 * HR,
      active: true,
      acked: false,
      message: 'Demand above 90 % of contract MDI',
      value: 1035,
      limit: 0.9 * CONTRACT_MDI_KW,
      unit: 'kW',
    });
    A({
      type: 'power_factor',
      meterId: 'm07',
      priority: 'M',
      time: NOW - 5.2 * HR,
      active: true,
      acked: false,
      message: 'Power factor below 0.90',
      value: 0.84,
      limit: 0.9,
    });
    A({
      type: 'voltage_ln',
      meterId: 'm05',
      priority: 'M',
      time: NOW - 0.4 * HR,
      active: true,
      acked: false,
      message: 'Voltage L-N low (phase B)',
      value: 216.2,
      limit: 218.5,
      unit: 'V',
      durationS: 45,
      magnitudePct: (216.2 / 230) * 100,
    });
    A({
      type: 'power_factor',
      meterId: 'm04',
      priority: 'L',
      time: NOW - 9.1 * HR,
      active: true,
      acked: true,
      ackedBy: 'operator',
      ackedAt: NOW - 8 * HR,
      message: 'Power factor below 0.90',
      value: 0.86,
      limit: 0.9,
    });
    A({
      type: 'frequency',
      meterId: MAIN,
      priority: 'L',
      time: NOW - 1.3 * HR,
      active: true,
      acked: false,
      message: 'Frequency low',
      value: 49.62,
      limit: 49.7,
      unit: 'Hz',
    });
    /* ITIC voltage events (9 inside, 3 outside the envelope) */
    const vol = [
      [8, 85],
      [12, 92],
      [6.5, 84],
      [20, 93],
      [9, 88],
      [7, 109],
      [15, 94],
      [30, 95],
      [5.5, 83],
      [7, 72],
      [22, 86],
      [6, 117],
    ] as const;
    vol.forEach((v, k) => {
      const m = leaves[Math.floor(hash(k, 11) * 10)]!;
      const outside = k >= 9;
      A({
        type: 'voltage_ln',
        meterId: m,
        priority: outside ? 'H' : v[1] < 90 ? 'M' : 'L',
        time: NOW - (1.5 + k * 55 + hash(k, 12) * 30) * HR,
        active: false,
        acked: true,
        ackedBy: 'operator',
        message: v[1] > 100 ? 'Voltage L-N high' : 'Voltage L-N low',
        value: +((230 * v[1]) / 100).toFixed(1),
        limit: v[1] > 100 ? 241.5 : 218.5,
        unit: 'V',
        durationS: v[0],
        magnitudePct: v[1],
      });
    });
    /* other history */
    const kinds: [AlarmType, 'H' | 'M' | 'L', string, number | null, number | null, string][] = [
      ['power_factor', 'M', 'Power factor below 0.90', 0.82 + 0, 0.9, ''],
      ['power_factor', 'L', 'Power factor below 0.90', 0.87, 0.9, ''],
      ['demand_mdi', 'M', 'Demand above 85 % of contract MDI', 960, 935, 'kW'],
      ['demand_mdi', 'H', 'Demand above 90 % of contract MDI', 1012, 990, 'kW'],
      ['frequency', 'M', 'Frequency low', 49.55, 49.7, 'Hz'],
      ['comm_loss', 'H', 'No response from meter (timeout)', null, null, ''],
    ];
    for (let k = 0; k < 14; k++) {
      const kd = kinds[k % kinds.length]!;
      const mid =
        kd[0] === 'demand_mdi' || kd[0] === 'frequency'
          ? MAIN
          : kd[0] === 'comm_loss'
            ? hash(k, 3) < 0.5
              ? 'm06'
              : 'm11'
            : leaves[Math.floor(hash(k, 5) * 10)]!;
      add({
        type: kd[0],
        meterId: mid,
        priority: kd[1],
        time: NOW - (14 + hash(k, 21) * 26 * 24) * HR,
        active: false,
        acked: hash(k, 22) < 0.9,
        ackedBy: 'operator',
        message: kd[2],
        value:
          kd[3] == null
            ? null
            : +(kd[3] * (1 + 0.02 * (hash(k, 23) - 0.5))).toFixed(kd[5] === 'kW' ? 0 : 2),
        limit: kd[4],
        unit: kd[5],
      });
    }
    /* system events */
    [
      'Collector service started',
      'Configuration changed (tariff table)',
      'User signed in',
      'Report generated (Energy Usage)',
      'Backup completed',
      'Collector service restarted',
      'Meter template updated',
      'User signed out',
      'Data gap repaired',
      'Meter counter reset detected (m06), delta discarded',
      'Collector watchdog restarted polling after stall',
      'Meter counter reset detected (m11), delta discarded',
      'Collector watchdog: no data for 5 min, recovered',
    ].forEach((m, k) => {
      add({
        kind: 'event',
        type: 'system',
        meterId: null,
        priority: 'L',
        time: NOW - (3 + k * 71 + hash(k, 41) * 40) * HR,
        active: false,
        acked: true,
        message: m,
        value: null,
        limit: null,
        unit: '',
      });
    });
    raw.sort((a, b) => a.time! - b.time!);
    raw.forEach((a, i) => {
      a.id = 'A-' + (1001 + i);
      if (!a.active)
        a.clearedAt =
          a.time! + (a.durationS ? a.durationS * 1000 : (20 + hash(i, 61) * 200) * 60000);
      if (a.acked && !a.ackedAt) a.ackedAt = (a.clearedAt || a.time!) + 10 * 60000;
      if (a.kind === 'alarm' && !a.durationS && !a.active)
        a.durationS = Math.round((a.clearedAt! - a.time!) / 1000);
    });
    alarmList.push(...(raw as MockupAlarm[]));
  })();
  /** Newest first. */
  function alarms(f: AlarmFilter = {}): MockupAlarm[] {
    const out = alarmList
      .filter(
        (a) =>
          (f.kind == null || a.kind === f.kind) &&
          (f.active == null || a.active === f.active) &&
          (f.acked == null || a.acked === f.acked) &&
          (f.priority == null || a.priority === f.priority) &&
          (f.type == null || a.type === f.type) &&
          (f.meterId == null || a.meterId === f.meterId) &&
          (f.from == null || a.time >= f.from) &&
          (f.to == null || a.time < f.to),
      )
      .sort((a, b) => b.time - a.time);
    return f.limit ? out.slice(0, f.limit) : out;
  }
  function activeCounts(): { H: number; M: number; L: number } {
    const c = { H: 0, M: 0, L: 0 };
    alarms({ kind: 'alarm', active: true }).forEach((a) => {
      c[a.priority]++;
    });
    return c;
  }
  function ackAlarm(id: string, user?: string, realNowMs?: number): void {
    alarmList.forEach((a) => {
      if (a.id === id && !a.acked) {
        a.acked = true;
        a.ackedBy = user || 'operator';
        a.ackedAt = clockNow(realNowMs);
      }
    });
  }

  /* ---------- misc ---------- */
  function weather(): MockupWeather {
    return {
      location: 'Lahore (example)',
      condition: 'Partly cloudy',
      icon: 'partly',
      tempC: 19,
      feelsC: 18,
      windKmh: 11,
      windDirDeg: 300,
      windDirLabel: 'West-north-west',
      today: { high: 23, low: 9 },
      yesterday: { high: 22, low: 10 },
      tomorrow: { high: 25, low: 10 },
      rainChancePct: 10,
      yesterdayRainMm: 0,
      updatedMinAgo: 4,
    };
  }
  function meterInfo(n: MockupNode): MockupMeterInfo {
    const area =
      n.parent && nodes[n.parent]!.type === 'area'
        ? nodes[n.parent]!.name
        : n.isTotal
          ? 'Site'
          : '';
    return {
      id: n.id,
      name: n.name,
      parent: n.parent,
      area,
      icon: n.icon,
      isTotal: !!n.isTotal,
      retired: !!n.retired,
      online: !n.offline,
      unit: n.unit,
      gateway: n.gateway,
      model: 'Generic Modbus meter (example)',
      lastSeen: n.offline ? MOCKUP_NOW - 6.8 * HR : null,
    };
  }
  /** Includes the retired meter, flagged retired:true. */
  const allMeters = () =>
    [nodes[MOCKUP_MAIN]!, ...LEAF_DEFS.map((d) => nodes[d.id]!)].map(meterInfo);
  /** Active meters only: retired never counted. */
  const meters = () => allMeters().filter((m) => !m.retired);
  /** % of active meters online. */
  function health(): number {
    const m = meters();
    return Math.round((100 * m.filter((x) => x.online).length) / m.length);
  }

  /* ---------- selfCheck (the mockup's assertions) ---------- */
  function selfCheck(): SelfCheckResult {
    const d: SelfCheckResult['details'] = [];
    let ok = true;
    const chk = (name: string, pass: boolean, info = '') => {
      d.push({ name, ok: !!pass, info });
      if (!pass) ok = false;
    };
    const close = (a: number, b: number) =>
      Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
    const mainS = nodeSeries(MOCKUP_MAIN);
    let worst = 0;
    let minL = 1;
    let maxL = 0;
    let bad = 0;
    for (let h = 0; h < N; h++) {
      let sum = 0;
      for (let i = 0; i < leaves.length; i++) sum += kwhArr[leaves[i]!]![h]!;
      const loss = mainS.kwh[h]! / sum - 1;
      worst = Math.max(worst, Math.abs(mainS.kwh[h]! - sum * (1 + lossArr[h]!)));
      if (loss < minL) minL = loss;
      if (loss > maxL) maxL = loss;
      if (loss < 0.0299 || loss > 0.0501) bad++;
    }
    chk(
      'incomer = sum(leaves) + loss, all hours',
      worst < 1e-6,
      'max abs diff ' + worst.toExponential(2),
    );
    chk(
      'loss within 3-5 %',
      bad === 0,
      (minL * 100).toFixed(2) + ' - ' + (maxL * 100).toFixed(2) + ' %',
    );
    const ranges: [number, number, string][] = [
      [Date.UTC(2026, 0, 1), Date.UTC(2027, 0, 1), 'year'],
      [Date.UTC(2026, 10, 1), Date.UTC(2026, 11, 1), 'month'],
      [Date.UTC(2026, 10, 22), Date.UTC(2026, 11, 6), 'week'],
    ];
    ranges.forEach((r) => {
      const tot = energy(MOCKUP_MAIN, r[0], r[1], 'total');
      (['hour', 'day', 'week', 'month'] as const).forEach((g) => {
        const s = energy(MOCKUP_MAIN, r[0], r[1], g).reduce((a, b) => a + (b.v || 0), 0);
        chk('total(' + r[2] + ') == sum by ' + g, close(tot, s), tot.toFixed(1) + ' kWh');
      });
    });
    const c = cost(MOCKUP_MAIN, Date.UTC(2026, 10, 4), Date.UTC(2026, 11, 4), 'total');
    chk(
      'cost total = parts',
      close(c.total, c.offpeak + c.peak + c.mdi + c.fixed),
      'PKR ' + Math.round(c.total),
    );
    chk(
      'carbon = kWh x 0.4 / 1000',
      close(
        carbon(MOCKUP_MAIN, MOCKUP_START, MOCKUP_NOW, 'total'),
        energy(MOCKUP_MAIN, MOCKUP_START, MOCKUP_NOW, 'total') * 0.0004,
      ),
    );
    const a0 = MOCKUP_START;
    const a1 = MOCKUP_NOW;
    const T = (s: Selection) => energy(s, a0, a1, 'total');
    chk(
      'rule 1: empty selection = total meter (null/undefined/[])',
      close(T(null), T(MOCKUP_MAIN)) &&
        close(T([]), T(MOCKUP_MAIN)) &&
        close(T(undefined), T(MOCKUP_MAIN)) &&
        resolve(null)[0] === MOCKUP_MAIN &&
        nodes[resolve(null)[0]!]!.isTotal === true,
    );
    chk(
      'rule 1: empty selection is NOT sum of all meters',
      !close(
        T(null),
        leaves.reduce((a, l) => a + T(l), 0),
      ),
      'total meter includes losses',
    );
    chk(
      'rule 2: ancestor + own descendant = ancestor only',
      close(T(['area-a', 'm02']), T('area-a')) && resolve(['m02', 'area-a']).join() === 'area-a',
    );
    chk(
      'rule 2: main + any node = main only',
      close(T([MOCKUP_MAIN, 'm07', 'utilities']), T(MOCKUP_MAIN)),
    );
    chk('rule 2: unrelated siblings add', close(T(['m02', 'm03']), T('m02') + T('m03')));
    const ret = allMeters().filter((m) => m.retired);
    chk('rule 3: demo has a retired meter', ret.length >= 1, ret.map((m) => m.id).join());
    chk(
      'rule 3: retired meter excluded from meter counts',
      meters().every((m) => !m.retired) && meters().length === allMeters().length - ret.length,
      meters().length + ' active of ' + allMeters().length,
    );
    chk(
      'rule 3: retired meter contributes nothing to totals',
      T(['m12']) === 0 &&
        close(T(['m12', 'm02']), T('m02')) &&
        close(T('utilities'), T(['m07', 'm08', 'm09'])),
    );
    chk(
      'rule 3: retired meter not in area leaf set',
      leafIdsOf('utilities').indexOf('m12') < 0 &&
        leafIdsOf(MOCKUP_MAIN).indexOf('m12') < 0 &&
        live('m12') === null,
    );
    chk(
      'health uses active meters only',
      health() === Math.round((100 * 10) / 11),
      health() + ' %',
    );
    return { ok, details: d };
  }

  return {
    START: MOCKUP_START,
    NOW: MOCKUP_NOW,
    HOURS: N,
    MAIN: MOCKUP_MAIN,
    contractMdiKw: CONTRACT_MDI_KW,
    tariff: TARIFF,
    hierarchy: treeOf('utility'),
    nodes,
    node: (id: string) => nodes[id] ?? null,
    meters,
    allMeters,
    leafMeterIds: () => leaves.slice(),
    leafIdsOf,
    resolve,
    isAncestor,
    energy,
    kvarh,
    peakDemand,
    cost,
    carbon,
    bins,
    live,
    alarms,
    activeCounts,
    ackAlarm,
    typeLabels: TYPE_LABEL,
    weather,
    health,
    clockNow,
    selfCheck,
  };
}

export type MockupData = ReturnType<typeof createMockupData>;

let singleton: MockupData | undefined;
/** Lazy shared instance (generation is ~19k hours x 10 meters, a few ms; alarm acks persist per instance). */
export function getMockupData(): MockupData {
  return (singleton ??= createMockupData());
}
