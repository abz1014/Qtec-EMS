import type { MockHandler } from '../../../handlers/types';
import { json } from '../../../handlers/types';
import { FX_SITE_ID, data, isoOf, missing, parseRange, resolveId } from './fxCommon';

/**
 * Per-meter data health of the window (mockup `dq`): the share of it, up to the demo data's "now", in which the meter
 * was not in a communication-loss alarm. Cooling Fan B3 (open outage) is 98.6 %, Loading Dock 99.7 %, the rest 100 %.
 */
function availability(meterId: string, from: number, to: number): number {
  const d = data();
  const end = Math.min(to, d.NOW);
  const span = end - from;
  if (span <= 0) return 100;
  let out = 0;
  for (const a of d.alarms({ kind: 'alarm', type: 'comm_loss' })) {
    if (a.meterId !== meterId) continue;
    const s = Math.max(a.time, from);
    const e = Math.min(a.active ? d.NOW : (a.clearedAt ?? d.NOW), end);
    if (e > s) out += e - s;
  }
  return Math.max(0, 100 * (1 - out / span));
}

/**
 * GET /health and GET /data-health. Data health is the demo data's definition: the share of active meters
 * online now (retired never counted), so the site shows `health()` (91 %). An online meter is 100, the
 * offline one 0. A node query scopes it to the meters below the node.
 */
/** GET /health in the mock: a healthy server with a few alarm write counters (the real body, see contracts `Health`). */
const MOCK_HEALTH = {
  status: 'ok',
  db: 'up',
  live: 'up',
  version: 'mock',
  mock: true,
  alarmWrites: { queued: 0, coalesced: 3, extremesMerged: 1, dropped: 0, deadLetters: 0 },
};

export const healthHandler: MockHandler = ({ path, url }) => {
  if (path === '/health') return json(MOCK_HEALTH);
  if (path !== '/data-health') return undefined;
  const d = data();
  const q = url.searchParams;
  const nodeId = q.get('nodeId');
  const site = q.get('siteId');
  if (site !== null && site !== FX_SITE_ID) return missing(`site "${site}" not found`);

  const scoped = !!nodeId && nodeId !== FX_SITE_ID;
  let ids: string[];
  if (scoped) {
    if (resolveId(nodeId!) === undefined) return missing(`node "${nodeId}" not found`);
    ids = d.nodes[nodeId!]!.type === 'meter' ? [nodeId!] : d.leafIdsOf(nodeId!);
  } else {
    ids = d.meters().map((m) => m.id);
  }
  // Retired meters never count: a node with only retired meters below it has nothing to measure.
  const meters = d.meters().filter((m) => ids.includes(m.id));
  if (!meters.length)
    return json({
      pct: null,
      goodSlots: 0,
      expectedSlots: 0,
      devices: [],
      reason: `node "${nodeId}" has no devices below it`,
    });
  const range = parseRange(q);
  const to = range?.to ?? d.NOW;
  const from = range?.from ?? to - 24 * 3_600_000;
  const online = meters.filter((m) => m.online).length;
  const pct = scoped ? Math.round((100 * online) / meters.length) : d.health();
  const expectedSlots = Math.round(((to - from) / 60_000) * meters.length);
  return json({
    pct,
    goodSlots: Math.round((expectedSlots * pct) / 100),
    expectedSlots,
    devices: meters.map((m) => ({
      id: m.id,
      pct: availability(m.id, from, to),
      lastGood: isoOf(m.lastSeen ?? Math.min(to, d.NOW)),
    })),
  });
};
