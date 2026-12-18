/**
 * Shared test data for the template specs (B5.4t): a small site, its energy answers shaped like
 * `GET /energy/nodes`, a stats source made of 1-minute samples, and fake ports that record every call's signal.
 * Not used at runtime.
 */
import {
  DEFAULT_CALENDAR_RULE,
  averageBasis,
  meterHoursOf,
  planNodeEnergy,
  type CostResponse,
  type DeviceAmount,
  type EnergyBucket,
  type EnergyGrain,
  type HierarchyNode,
  type HierarchyResponse,
  type NodeEnergy,
  type NodeEnergyNode,
  type ReportParams,
} from '@qtech-ems/contracts';
import {
  hierarchySnapshot,
  type DeviceRef,
  type HierarchySnapshot,
  type PortStatEntry,
  type ReportDataPorts,
} from './report-scope';
import { bucketValue } from './energy-usage';

const OFFSET = 5 * 3_600_000;
const DAY = 86_400_000;
/** Midnight of 1 Dec 2026, Pakistan time. */
export const DAY1 = Date.parse('2026-12-01T00:00:00+05:00');
/** Evening of day 3: day 3 is still running. */
export const NOW = Date.parse('2026-12-03T18:00:00+05:00');
export const siteIso = (ms: number): string =>
  `${new Date(ms + OFFSET).toISOString().slice(0, 19)}+05:00`;

const node = (
  id: string,
  parentId: string | null,
  kind: HierarchyNode['kind'],
  name: string,
  deviceId: string | null = null,
  isTotal = false,
  depth = 0,
): HierarchyNode => ({
  id,
  parentId,
  kind,
  name,
  deviceId,
  isTotal,
  sortOrder: 0,
  path: `/${id}/`,
  depth,
});

/**
 * site
 *   m_tot  (Total meter D_TOT, "Main incomer")
 *   prod   Production: m1 (D1 Compressor), m2 (D2 Chiller)
 *   util   Utilities:  m3 (D3 Lighting), m4 (D4 Old pump, retired)
 * D5 is an enabled meter that is not placed.
 */
export function siteHierarchy(): HierarchyResponse {
  return {
    siteId: 'site1',
    revision: 1,
    nodes: [
      node('site', null, 'site', 'Demo site'),
      node('m_tot', 'site', 'meter', 'Main incomer', 'D_TOT', true, 1),
      node('prod', 'site', 'area', 'Production', null, false, 1),
      node('m1', 'prod', 'meter', 'Compressor', 'D1', false, 2),
      node('m2', 'prod', 'meter', 'Chiller', 'D2', false, 2),
      node('util', 'site', 'area', 'Utilities', null, false, 1),
      node('m3', 'util', 'meter', 'Lighting', 'D3', false, 2),
      node('m4', 'util', 'meter', 'Old pump', 'D4', false, 2),
    ],
    unassigned: [{ id: 'D5', name: 'Spare meter', enabled: true }],
    retired: [{ id: 'D4', name: 'Old pump', enabled: false, nodeId: 'm4' }],
  };
}

/** The site plus D6, a disabled meter that is not placed in the tree (the adapter lists it under `retired`). */
export function siteWithUnplacedRetired(): HierarchyResponse {
  const h = siteHierarchy();
  return {
    ...h,
    retired: [...h.retired, { id: 'D6', name: 'Scrapped meter', enabled: false, nodeId: '' }],
  };
}

/** The site plus area "annex" whose only meter, m7 (D7), is retired. */
export function siteWithRetiredOnlyArea(): HierarchyResponse {
  const h = siteHierarchy();
  return {
    ...h,
    nodes: [
      ...h.nodes,
      node('annex', 'site', 'area', 'Annex', null, false, 1),
      node('m7', 'annex', 'meter', 'Old annex meter', 'D7', false, 2),
    ],
    retired: [...h.retired, { id: 'D7', name: 'Old annex meter', enabled: false, nodeId: 'm7' }],
  };
}

/** A hierarchy with no Total meter at the site, so the site total is a sum of its meters. */
export function sumSiteHierarchy(): HierarchyResponse {
  const h = siteHierarchy();
  return { ...h, nodes: h.nodes.filter((n) => n.id !== 'm_tot') };
}

/** One day of a counter in Wh (`null` = no reading; `partial` = a communication gap in the day). */
export type DayValue = number | null | { wh: number; partial: true };

export function dayBucket(dayStart: number, v: DayValue): EnergyBucket {
  const ts = new Date(dayStart).toISOString();
  // A day still running holds only the minutes up to `NOW` (the service clips expected minutes to now).
  const expected = Math.max(0, Math.min(1440, Math.round((NOW - dayStart) / 60_000)));
  if (v === null)
    return {
      ts,
      energy: null,
      nOk: 0,
      nGap: expected,
      nReset: 0,
      minutes: 0,
      expectedMinutes: expected,
      complete: false,
    };
  const wh = typeof v === 'number' ? v : v.wh;
  const partial = typeof v !== 'number';
  // Since migration 0021 the minutes of a gap are spread and counted: `minutes` holds them, `nGap` names them.
  const measured = partial ? expected - 60 : expected;
  return {
    ts,
    energy: String(wh),
    nOk: measured,
    nGap: partial ? 60 : 0,
    nReset: 0,
    minutes: expected,
    expectedMinutes: expected,
    complete: !partial,
  };
}

/** Per device and day, in Wh. */
export type Counters = Record<string, DayValue[]>;

export const ACTIVE_WH: Counters = {
  D_TOT: [1_000_000, 1_100_000, 900_000],
  D1: [300_000, 350_000, 250_000],
  D2: [200_000, null, { wh: 180_000, partial: true }],
  D3: [150_000, 160_000, 140_000],
  D4: [50_000, 40_000, 30_000],
  D5: [10_000, 10_000, 10_000],
};

export const REACTIVE_VARH: Counters = {
  D_TOT: [400_000, 600_000, 500_000],
  D1: [100_000, 150_000, 120_000],
  D2: [80_000, null, 70_000],
  D3: [20_000, 30_000, 25_000],
  D4: [10_000, 10_000, 10_000],
  D5: [5_000, 5_000, 5_000],
};

/**
 * A `GET /energy/nodes` answer for daily buckets from `DAY1`, built the way `NodeEnergyService` builds it
 * (node totals planned by `planNodeEnergy`, retired meters never counted).
 */
export function nodeEnergyOf(
  h: HierarchyResponse,
  counters: Counters,
  opts: { tagKey?: string; unit?: string; unitOut?: 'kWh' | 'kvarh'; days?: number } = {},
): NodeEnergy {
  const tagKey = opts.tagKey ?? 'e_act_del';
  const rawUnit = opts.unit ?? 'Wh';
  const days = opts.days ?? 3;
  const amounts = new Map<string, DeviceAmount>();
  const devices = Object.entries(counters)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([deviceId, vals]) => {
      const series = vals.slice(0, days).map((v, i) => dayBucket(DAY1 + i * DAY, v));
      const have = series.filter((b) => b.energy !== null);
      const total = have.length
        ? Math.round(have.reduce((a, b) => a + Number(b.energy) / 1000, 0) * 1000) / 1000
        : null;
      const complete = series.length > 0 && series.every((b) => b.complete);
      amounts.set(deviceId, { total, complete });
      return { deviceId, tagKey, unit: rawUnit, series, total, complete };
    });
  const retired = new Set(h.retired.map((r) => r.id));
  const plan = planNodeEnergy(h.nodes, (d) => amounts.get(d), { retired });
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  const nodes: NodeEnergyNode[] = h.nodes.map((n) => {
    const a = plan.get(n.id)!;
    return {
      nodeId: n.id,
      parentId: n.parentId,
      kind: n.kind,
      name: n.name,
      deviceId: n.deviceId,
      isTotal: n.isTotal,
      basis: a.basis,
      total: a.total === null ? null : r3(a.total),
      complete: a.complete,
      childrenTotal: a.childrenTotal === null ? null : r3(a.childrenTotal),
      unmeteredTotal: a.unmeteredTotal === null ? null : r3(a.unmeteredTotal),
      unmeteredPct: null,
    };
  });
  return {
    siteId: h.siteId,
    tagKey,
    grain: 'day',
    from: new Date(DAY1).toISOString(),
    to: new Date(DAY1 + days * DAY).toISOString(),
    unit: opts.unitOut ?? 'kWh',
    nodes,
    devices,
    unassigned: h.unassigned.map((d) => d.id),
    warnings: [],
  };
}

/** The window of the specs: 1 to 3 December 2026 as a custom range, daily. */
export function params(over: Partial<ReportParams> = {}): ReportParams {
  return {
    template: 'energy_usage',
    sources: [],
    period: 'custom',
    from: siteIso(DAY1),
    to: siteIso(DAY1 + 3 * DAY),
    rollup: 'day',
    compare: false,
    includeQuality: true,
    options: {},
    ...over,
  };
}

/** 1-minute demand samples (kW) of a device: a flat load with one peak a day at a known minute. */
export interface DemandSample {
  t: number;
  kw: number;
}
export function demandSamples(
  peaks: { dayIndex: number; minute: number; kw: number }[],
): DemandSample[] {
  const out: DemandSample[] = [];
  for (let d = 0; d < 3; d++) {
    for (let m = 0; m < 1440; m += 1)
      out.push({ t: DAY1 + d * DAY + m * 60_000, kw: 100 + (m % 7) });
  }
  for (const p of peaks) {
    const i = p.dayIndex * 1440 + p.minute;
    out[i] = { t: out[i]!.t, kw: p.kw };
  }
  return out;
}

export interface FakePortsOpts {
  hierarchy?: HierarchyResponse;
  active?: Counters;
  reactive?: Counters;
  /** sample_1m per device; stats read the maximum of the samples in [from, to). */
  samples?: Record<string, DemandSample[]>;
  settings?: { contractMdiKw: number | null; emissionFactorKgPerKwh: number | null };
  cost?: Pick<CostResponse['totals'], 'total'> & { configured: boolean };
  now?: number;
  /** The energy answers to use as they are (the golden), instead of building them from counters. */
  activeAnswer?: NodeEnergy;
  /** The hour-grain energy `deviceEnergy` answers from (the golden's); default: the same answer as `activeAnswer`. */
  hourlyAnswer?: NodeEnergy;
}

export type FakePorts = ReportDataPorts & {
  /** Every port call: its name and the signal it received. */
  calls: { name: string; signal: AbortSignal | undefined }[];
};

/** The port's snapshot of a hierarchy: every device listed, disabled unplaced ones under `retired`. */
export function snapshotOf(h: HierarchyResponse): HierarchySnapshot {
  const devices = new Map<string, DeviceRef>();
  for (const n of h.nodes)
    if (n.deviceId) devices.set(n.deviceId, { id: n.deviceId, name: n.name, enabled: true });
  for (const r of h.retired) devices.set(r.id, { id: r.id, name: r.name, enabled: false });
  for (const u of h.unassigned) devices.set(u.id, { id: u.id, name: u.name, enabled: u.enabled });
  return hierarchySnapshot(h, 'Demo site', [...devices.values()]);
}

/**
 * An hour-grain answer made from a day-grain one: each day's covered minutes become consecutive whole hours from its
 * start (the energy spread evenly, the estimated minutes in the first hours). A day without energy gives no hours. Test helper for `deviceEnergy`.
 */
export function hourlyOf(e: NodeEnergy): NodeEnergy {
  return {
    ...e,
    grain: 'hour',
    devices: e.devices.map((d) => ({
      ...d,
      series: d.series.flatMap((b) => {
        if (b.energy === null || b.minutes <= 0) return [];
        const hours = Math.ceil(b.minutes / 60);
        return Array.from({ length: hours }, (_v, h) => {
          const minutes = Math.min(60, b.minutes - 60 * h);
          // the estimated (gap) minutes of the day sit in its first hours
          const gap = Math.max(0, Math.min(minutes, b.nGap - 60 * h));
          return {
            ts: new Date(Date.parse(b.ts) + h * 3_600_000).toISOString(),
            energy: String((Number(b.energy) * minutes) / b.minutes),
            nOk: minutes - gap,
            nGap: gap,
            nReset: 0,
            minutes,
            expectedMinutes: 60,
            complete: gap === 0,
          };
        });
      }),
    })),
  };
}

const unexpected = (name: string) => (): Promise<never> =>
  Promise.reject(new Error(`unexpected port call: ${name}`));

export function fakePorts(o: FakePortsOpts = {}): FakePorts {
  const h = o.hierarchy ?? siteHierarchy();
  const snap = snapshotOf(h);
  const calls: FakePorts['calls'] = [];
  const rec = (name: string, signal: AbortSignal | undefined) => calls.push({ name, signal });
  return {
    calls,
    now: () => o.now ?? NOW,
    hierarchy: (_id, signal) => {
      rec('hierarchy', signal);
      return Promise.resolve(snap);
    },
    deviceEnergy: (q, signal) => {
      rec('deviceEnergy', signal);
      const all =
        o.hourlyAnswer ?? hourlyOf(o.activeAnswer ?? nodeEnergyOf(h, o.active ?? ACTIVE_WH));
      return Promise.resolve({
        device: all.devices.find((d) => d.deviceId === q.deviceId) ?? null,
        warnings: [],
      });
    },
    energyAverage: (q, signal) => {
      rec('energyAverage', signal);
      const all =
        o.hourlyAnswer ?? hourlyOf(o.activeAnswer ?? nodeEnergyOf(h, o.active ?? ACTIVE_WH));
      return Promise.resolve(
        averageBasis({
          unit: q.unit,
          meters: q.deviceIds.map((id) => meterHoursOf(all.devices, id, 'e_act_del', bucketValue)),
          from: q.from,
          to: q.to,
          now: q.now,
          cut: { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' },
        }),
      );
    },
    availability: unexpected('availability'),
    liveStatus: unexpected('liveStatus'),
    alarmPage: unexpected('alarmPage'),
    nodeEnergy: (q, signal) => {
      rec('nodeEnergy', signal);
      if (q.tagKey === 'e_react_del')
        return Promise.resolve(
          nodeEnergyOf(h, o.reactive ?? REACTIVE_VARH, {
            tagKey: 'e_react_del',
            unit: 'VARh',
            unitOut: 'kvarh',
          }),
        );
      return Promise.resolve(o.activeAnswer ?? nodeEnergyOf(h, o.active ?? ACTIVE_WH));
    },
    stats: (deviceId, keys, from, to, signal) => {
      rec('stats', signal);
      const s = (o.samples?.[deviceId] ?? []).filter(
        (x) => x.t >= from.getTime() && x.t < to.getTime(),
      );
      const best = s.reduce<DemandSample | null>(
        (m, x) => (m === null || x.kw > m.kw ? x : m),
        null,
      );
      const key = keys[0]!;
      const e: PortStatEntry = {
        key,
        unit: 'kW',
        max: best ? best.kw : null,
        maxAt: best ? new Date(best.t).toISOString() : null,
      };
      return Promise.resolve({ stats: [e] });
    },
    bucketPeaks: (q, signal) => {
      rec('bucketPeaks', signal);
      return Promise.resolve(
        q.deviceIds.map((d) =>
          q.windows.map((w) => {
            const s = (o.samples?.[d] ?? []).filter(
              (x) => x.t >= w.from.getTime() && x.t < w.to.getTime(),
            );
            const best = s.reduce<DemandSample | null>(
              (m, x) => (m === null || x.kw > m.kw ? x : m),
              null,
            );
            return [
              {
                key: q.keys[0]!,
                unit: 'kW',
                max: best ? best.kw : null,
                maxAt: best ? new Date(best.t).toISOString() : null,
              },
            ];
          }),
        ),
      );
    },
    cost: (_q, signal) => {
      rec('cost', signal);
      const c = o.cost ?? { configured: false, total: null };
      return Promise.resolve({
        configured: c.configured,
        currency: 'PKR',
        from: '',
        to: '',
        offpeakKwh: null,
        peakKwh: null,
        mdiPeakKw: null,
        totals: { total: c.total },
        buckets: [],
        warnings: [],
      } as unknown as CostResponse);
    },
    siteSettings: (_id, signal) => {
      rec('siteSettings', signal);
      return Promise.resolve(o.settings ?? { contractMdiKw: null, emissionFactorKgPerKwh: null });
    },
  };
}

/** Ports that never answer: for the "stops promptly on abort" tests. */
export function hangingPorts(): FakePorts {
  const base = fakePorts();
  const never = <T>(name: string, signal: AbortSignal | undefined): Promise<T> => {
    base.calls.push({ name, signal });
    return new Promise<T>(() => undefined);
  };
  return {
    ...base,
    hierarchy: (_i, s) => never('hierarchy', s),
    nodeEnergy: (_q, s) => never('nodeEnergy', s),
    stats: (_d, _k, _f, _t, s) => never('stats', s),
    bucketPeaks: (_q, s) => never('bucketPeaks', s),
    cost: (_q, s) => never('cost', s),
    siteSettings: (_i, s) => never('siteSettings', s),
  };
}

export type { EnergyGrain };
