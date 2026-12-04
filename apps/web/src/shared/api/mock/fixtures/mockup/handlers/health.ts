import type { MockHandler } from '../../../handlers/types';
import { json } from '../../../handlers/types';
import { FX_SITE_ID, data, isoOf, missing, parseRange, resolveId } from './fxCommon';

/**
 * GET /health and GET /data-health. Data health is the demo data's definition: the share of active meters
 * online now (retired never counted), so the site shows `health()` (91 %). An online meter is 100, the
 * offline one 0. A node query scopes it to the meters below the node.
 */
export const healthHandler: MockHandler = ({ path, url }) => {
  if (path === '/health') return json({ status: 'ok', mock: true });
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
      pct: m.online ? 100 : 0,
      lastGood: isoOf(m.lastSeen ?? Math.min(to, d.NOW)),
    })),
  });
};
