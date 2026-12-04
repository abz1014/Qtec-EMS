import {
  planNodeEnergy,
  type Energy,
  type EnergyBucket,
  type NodeEnergy,
  type NodeEnergyDevice,
  type NodeEnergyUnit,
} from '@qtech-ems/contracts';
import type { EnergyBin } from '../types';
import { json, type MockHandler } from '../../../handlers/types';
import {
  FX_SITE_ID,
  activeDeviceIds,
  bad,
  data,
  fxNodes,
  isoOf,
  listParam,
  missing,
  parseGrain,
  parseRange,
  type FxGrain,
} from './fxCommon';

const isReactive = (tagKey: string) => tagKey.startsWith('e_react');
/** Counters the demo data can answer: active energy (delivered) and reactive energy. */
const supported = (tagKey: string) => tagKey === 'e_act_del' || isReactive(tagKey);

/** Per-bin energy of one device from the demo data (null bins, no data yet, are dropped). */
export function deviceBins(
  deviceId: string,
  tagKey: string,
  from: number,
  to: number,
  grain: FxGrain,
): EnergyBin[] {
  if (!supported(tagKey)) return [];
  const d = data();
  const bins = isReactive(tagKey)
    ? d.kvarh(deviceId, from, to, grain)
    : d.energy(deviceId, from, to, grain);
  return bins.filter((b) => b.v !== null);
}

function bucketOf(b: EnergyBin, unit: string): EnergyBucket {
  const expected = Math.round((b.t1 - b.t0) / 60_000);
  const kwh = b.v as number;
  return {
    ts: isoOf(b.t),
    energy: unit === 'Wh' || unit === 'VARh' ? String(Math.round(kwh * 1000)) : String(kwh),
    energyKwh: kwh,
    nOk: expected,
    nGap: 0,
    nReset: 0,
    minutes: expected,
    expectedMinutes: expected,
    complete: true,
  };
}

function deviceEnergy(
  deviceId: string,
  tagKey: string,
  from: number,
  to: number,
  grain: FxGrain,
): NodeEnergyDevice {
  const unit = isReactive(tagKey) ? 'VARh' : 'Wh';
  const bins = deviceBins(deviceId, tagKey, from, to, grain);
  const series = bins.map((b) => bucketOf(b, unit));
  return {
    deviceId,
    tagKey,
    unit: supported(tagKey) ? unit : null,
    series,
    total: bins.length ? bins.reduce((a, b) => a + (b.v as number), 0) : null,
    complete: bins.length > 0,
  };
}

/** A retired meter: no series at all (never zeros), no total. */
const retiredDevice = (deviceId: string, tagKey: string): NodeEnergyDevice => ({
  deviceId,
  tagKey,
  unit: supported(tagKey) ? (isReactive(tagKey) ? 'VARh' : 'Wh') : null,
  series: [],
  total: null,
  complete: false,
});

/** GET /energy/nodes from the demo data and the contracts planner (same rules as the API). */
function nodeEnergy(q: URLSearchParams): Response {
  const tagKey = q.get('tagKey') ?? 'e_act_del';
  const range = parseRange(q);
  if (!range) return bad('bad range');
  const grain = parseGrain(q);
  const filter = listParam(q, 'deviceId');
  const active = new Set(activeDeviceIds());
  const unknown = filter.find((d) => !data().nodes[d]);
  if (unknown) return missing(`device "${unknown}" not found`);
  // Retired meters are never counted: absent from the unfiltered answer; asked for by id they answer empty.
  const ids = filter.length ? filter : [...active];
  const retired = ids.filter((d) => !active.has(d));
  const devices = ids.map((id) =>
    active.has(id)
      ? deviceEnergy(id, tagKey, range.from, range.to, grain)
      : retiredDevice(id, tagKey),
  );

  const amounts = new Map(
    devices.map((d) => [d.deviceId, { total: d.total, complete: d.complete }]),
  );
  const nodes = filter.length ? [] : fxNodes().filter((n) => !n.retired);
  const plan = planNodeEnergy(nodes, (dev) => amounts.get(dev));
  const unit: NodeEnergyUnit = isReactive(tagKey) ? 'kvarh' : 'kWh';
  const out: NodeEnergy = {
    siteId: filter.length ? null : FX_SITE_ID,
    tagKey,
    grain,
    from: q.get('from') ?? '',
    to: q.get('to') ?? '',
    unit,
    nodes: nodes.map((n) => {
      const a = plan.get(n.id)!;
      return {
        nodeId: n.id,
        parentId: n.parentId,
        kind: n.kind,
        name: n.name,
        deviceId: n.deviceId,
        isTotal: n.isTotal,
        basis: a.basis,
        total: a.total,
        complete: a.complete,
        childrenTotal: a.childrenTotal,
        unmeteredTotal: a.unmeteredTotal,
        unmeteredPct:
          a.unmeteredTotal !== null && a.total !== null && a.total > 0
            ? Math.round((a.unmeteredTotal / a.total) * 10000) / 100
            : null,
      };
    }),
    devices,
    unassigned: [],
    warnings: [
      ...(supported(tagKey) ? [] : [`tag "${tagKey}" is not available in the demo data`]),
      ...retired.map((d) => `device "${d}" is retired: no energy is counted`),
    ],
  };
  return json(out);
}

/** GET /energy: raw bucket series per device and tag. */
function rawEnergy(q: URLSearchParams): Response {
  const range = parseRange(q);
  if (!range) return bad('bad range');
  const grain = parseGrain(q, 'hour');
  const ids = listParam(q, 'deviceId');
  const keys = listParam(q, 'tagKey');
  const active = new Set(activeDeviceIds());
  const tags: Energy['tags'] = [];
  for (const id of ids) {
    if (!data().nodes[id]) return bad(`unknown device ${id}`);
    for (const key of keys) {
      const dev = active.has(id)
        ? deviceEnergy(id, key, range.from, range.to, grain)
        : retiredDevice(id, key);
      tags.push({ deviceId: id, tagKey: key, unit: dev.unit, series: dev.series });
    }
  }
  return json({ grain, from: q.get('from') ?? '', to: q.get('to') ?? '', tags } satisfies Energy);
}

/** Fixture-mode handler (owner: FX2): GET /energy/nodes and GET /energy. */
export const energyHandler: MockHandler = ({ path, url }) => {
  if (path === '/energy/nodes') return nodeEnergy(url.searchParams);
  if (path === '/energy') return rawEnergy(url.searchParams);
  return undefined;
};
