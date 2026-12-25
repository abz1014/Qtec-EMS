import {
  coverageFromIds,
  planNodeEnergy,
  rebucketManyToProductionDays,
  type MissingReason,
  type Energy,
  type EnergyBucket,
  type NodeEnergy,
  type NodeEnergyDevice,
  type NodeEnergyUnit,
} from '@qtech-ems/contracts';
import type { EnergyBin } from '../types';
import { DEFAULT_MOCK_CUT, averageResponse } from '../../../handlers/energyAverageMock';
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

/** Share of the incomer's energy the fixture's retired meter reports (real API: its own readings). */
const RETIRED_SHARE = 0.02;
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
  // The demo data has no history for the retired meter (the mockup never reads it). The real API answers a retired meter's
  // own readings, so the fixture lends it a small, fixed share of the incomer's: enough for "retired is never counted" to
  // be observable. Nothing but this handler reads it, and it is never added to any node or parent total.
  const retired = !!d.node(deviceId)?.retired;
  const src = retired ? d.MAIN : deviceId;
  const raw = isReactive(tagKey) ? d.kvarh(src, from, to, grain) : d.energy(src, from, to, grain);
  const bins = retired
    ? raw.map((b) => ({ ...b, v: b.v === null ? null : b.v * RETIRED_SHARE }))
    : raw;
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

/** GET /energy/nodes from the demo data and the contracts planner (same rules as the API). */
function nodeEnergy(q: URLSearchParams): Response {
  const tagKey = q.get('tagKey') ?? 'e_act_del';
  const range = parseRange(q);
  if (!range) return bad('bad range');
  const grain = parseGrain(q);
  const filter = listParam(q, 'deviceId');
  const unknown = filter.find((d) => !data().nodes[d]);
  if (unknown) return missing(`device "${unknown}" not found`);
  // Like the real service: every placed device is answered, a retired one with its own data (also when asked by id).
  // "Never counted" is the planner's job below: a retired meter is left out of every node and parent total.
  const placed = data()
    .allMeters()
    .map((m) => m.id);
  const ids = filter.length ? filter : placed;
  const retiredIds = new Set(placed.filter((id) => !activeDeviceIds().includes(id)));
  // like the real service: production days are summed from the hour rows, totals stay those of the hours
  const production = q.get('dayCut') === 'production';
  const devices = ids.map((id) =>
    deviceEnergy(id, tagKey, range.from, range.to, production ? 'hour' : grain),
  );
  if (production) {
    const days = rebucketManyToProductionDays(
      devices.map((d) => d.series),
      DEFAULT_MOCK_CUT,
    );
    devices.forEach((d, i) => (d.series = days[i]!));
  }

  const amounts = new Map(
    devices.map((d) => [d.deviceId, { total: d.total, complete: d.complete }]),
  );
  const nodes = filter.length ? [] : fxNodes();
  const plan = planNodeEnergy(nodes, (dev) => amounts.get(dev), { retired: retiredIds });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const nameOf = (id: string) => byId.get(id)?.name ?? id;
  // the fixture has no live link state: a meter without data in the period is reported as such
  const reasonOf = (): MissingReason => 'no_data';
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
        coverage: coverageFromIds(a.coverage, nameOf, reasonOf),
        unmeteredCoverage: coverageFromIds(a.unmeteredCoverage, nameOf, reasonOf),
      };
    }),
    devices,
    unassigned: [],
    warnings: supported(tagKey) ? [] : [`tag "${tagKey}" is not available in the demo data`],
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
  const tags: Energy['tags'] = [];
  for (const id of ids) {
    if (!data().nodes[id]) return bad(`unknown device ${id}`);
    for (const key of keys) {
      const dev = deviceEnergy(id, key, range.from, range.to, grain);
      tags.push({ deviceId: id, tagKey: key, unit: dev.unit, series: dev.series });
    }
  }
  return json({ grain, from: q.get('from') ?? '', to: q.get('to') ?? '', tags } satisfies Energy);
}

/** Fixture-mode handler (owner: FX2): GET /energy/nodes and GET /energy. */
export const energyHandler: MockHandler = ({ path, url }) => {
  if (path === '/energy/nodes') return nodeEnergy(url.searchParams);
  if (path === '/energy/average') {
    return averageResponse(
      url.searchParams,
      (id, tagKey, from, to) => {
        const range = parseRange(
          new URLSearchParams({
            from: new Date(from).toISOString(),
            to: new Date(to).toISOString(),
          }),
        );
        if (!range || !data().nodes[id]) return null;
        const d = deviceEnergy(id, tagKey, range.from, range.to, 'hour');
        return { unit: d.unit, series: d.series };
      },
      DEFAULT_MOCK_CUT,
      Date.now(),
    );
  }
  if (path === '/energy') return rawEnergy(url.searchParams);
  return undefined;
};
