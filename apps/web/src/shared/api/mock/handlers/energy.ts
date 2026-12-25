import {
  coverageFromIds,
  coverageShare,
  COVERAGE_MISSING_BELOW,
  planNodeEnergy,
  rebucketManyToProductionDays,
  type MissingReason,
  type NodeEnergy,
  type NodeEnergyUnit,
} from '@qtech-ems/contracts';
import * as engine from '../engine';
import * as history from '../history';
import { averageResponse } from './energyAverageMock';
import { mockHierarchy } from './hierarchy';
import { mockCalendarCut } from './productionCalendar';
import { json, type MockHandler } from './types';

const bad = (message: string) => json({ statusCode: 400, error: 'Bad Request', message }, 400);
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** GET /energy: raw bucket series (kept for API parity; the web reads /energy/nodes). */
export const energyHandler: MockHandler = ({ path, url }) => {
  if (path === '/energy/nodes') return nodeEnergy(url.searchParams);
  if (path === '/energy/average') {
    return averageResponse(
      url.searchParams,
      (id, tagKey, from, to) => {
        const e = history.energy(
          new URLSearchParams({
            grain: 'hour',
            tagKey,
            deviceId: id,
            from: new Date(from).toISOString(),
            to: new Date(to).toISOString(),
          }),
        );
        const t = 'error' in e ? undefined : e.tags[0];
        return t ? { unit: t.unit, series: t.series } : null;
      },
      mockCalendarCut(),
      Date.now(),
    );
  }
  if (path !== '/energy') return undefined;
  const r = history.energy(url.searchParams);
  return 'error' in r ? bad(r.error) : json(r);
};

/** GET /energy/nodes from the same mock series and the same planner as the API. */
function nodeEnergy(q: URLSearchParams) {
  const tagKey = q.get('tagKey') ?? 'e_act_del';
  const filter = q.getAll('deviceId').flatMap((s) => s.split(','));
  const h = mockHierarchy();
  const all = engine.listDevices();
  const known = new Set(all.map((d) => d.id));
  const missing = filter.find((d) => !known.has(d));
  if (missing)
    return json(
      { statusCode: 404, error: 'Not Found', message: `device "${missing}" not found` },
      404,
    );
  const nodes = filter.length > 0 ? [] : h.nodes;
  const ids = filter.length > 0 ? filter : all.filter((d) => d.enabled).map((d) => d.id);
  const eq = new URLSearchParams({
    tagKey,
    // like the API: production days are summed from the hour rows
    grain: q.get('dayCut') === 'production' ? 'hour' : (q.get('grain') ?? ''),
    from: q.get('from') ?? '',
    to: q.get('to') ?? '',
  });
  ids.forEach((id) => eq.append('deviceId', id));
  const e = history.energy(eq);
  if ('error' in e) return bad(e.error);

  const unit: NodeEnergyUnit = tagKey.startsWith('e_react') ? 'kvarh' : 'kWh';
  const devices: NodeEnergy['devices'] = e.tags.map((t) => {
    const vals = t.series.filter((b) => b.energy !== null);
    const total = vals.length
      ? round3(vals.reduce((a, b) => a + Number(b.energy) / 1000, 0))
      : null;
    // the share of the period and the reason, by the same rule as the API (F-10)
    const share =
      total === null
        ? null
        : coverageShare(t.series, {
            from: Date.parse(e.from),
            to: Date.parse(e.to),
            now: Date.now(),
          });
    const lost = engine.offlineSinceOf(t.deviceId) !== null;
    const lacking = total === null || (share ?? 1) < COVERAGE_MISSING_BELOW;
    return {
      deviceId: t.deviceId,
      tagKey,
      unit: t.unit,
      series: t.series,
      total,
      complete: t.series.length > 0 && t.series.every((b) => b.complete),
      ...(share !== null ? { coverage: share } : {}),
      ...(filter.length > 0 && lacking && (total === null || lost)
        ? { reason: (lost ? 'communication_lost' : 'no_data') as MissingReason }
        : {}),
    };
  });
  const shareOf = new Map(devices.map((d) => [d.deviceId, d.coverage]));
  if (q.get('dayCut') === 'production') {
    const days = rebucketManyToProductionDays(
      devices.map((d) => d.series),
      mockCalendarCut(),
    );
    devices.forEach((d, i) => (d.series = days[i]!));
  }
  const amounts = new Map(
    devices.map((d) => [
      d.deviceId,
      {
        total: d.total,
        complete: d.complete,
        ...(d.coverage !== undefined ? { coverage: d.coverage } : {}),
      },
    ]),
  );
  // like the API: retired meters are never counted (owner decision 2026-12-04)
  const retired = new Set(h.retired.map((d) => d.id));
  const plan = planNodeEnergy(nodes, (d) => amounts.get(d), { retired });
  const placed = new Set(h.nodes.map((n) => n.deviceId).filter(Boolean));
  const byId = new Map(h.nodes.map((n) => [n.id, n]));
  const nameOf = (id: string) => byId.get(id)?.name ?? id;
  // like the API: a meter that has stopped answering is "communication lost", one that is online but recorded nothing "no data"
  const reasonOf = (id: string): MissingReason | null => {
    const d = byId.get(id)?.deviceId;
    if (d && engine.offlineSinceOf(d) !== null) return 'communication_lost';
    return d && shareOf.get(d) !== undefined ? null : 'no_data';
  };
  const pctOf = (id: string) => shareOf.get(byId.get(id)?.deviceId ?? '') ?? null;
  const out: NodeEnergy = {
    siteId: filter.length > 0 ? null : h.siteId,
    tagKey,
    grain: (q.get('grain') ?? 'day') as NodeEnergy['grain'],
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
        total: a.total === null ? null : round3(a.total),
        complete: a.complete,
        childrenTotal: a.childrenTotal === null ? null : round3(a.childrenTotal),
        unmeteredTotal: a.unmeteredTotal === null ? null : round3(a.unmeteredTotal),
        unmeteredPct:
          a.unmeteredTotal !== null && a.total !== null && a.total > 0
            ? Math.round((a.unmeteredTotal / a.total) * 10000) / 100
            : null,
        coverage: coverageFromIds(a.coverage, nameOf, reasonOf, pctOf),
        unmeteredCoverage: coverageFromIds(a.unmeteredCoverage, nameOf, reasonOf, pctOf),
      };
    }),
    devices,
    unassigned:
      filter.length > 0 ? [] : all.filter((d) => d.enabled && !placed.has(d.id)).map((d) => d.id),
    warnings: [],
  };
  return json(out);
}
