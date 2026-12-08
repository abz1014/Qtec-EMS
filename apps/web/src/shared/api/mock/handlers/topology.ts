import {
  TOPOLOGY_CONNECTION_TYPES,
  roleAtLeast,
  type AlarmDto,
  type Device,
  type HierarchyResponse,
  type Overview,
  type TopologyConnectionDto,
  type TopologyDeviceDto,
  type TopologyDto,
  type TopologyQuality,
} from '@qtech-ems/contracts';
import { isCountedAd3 } from '../../../alarms/counts';
import * as engine from '../engine';
import { isFixtureMode } from '../fixtureMode';
import { getMockupData } from '../fixtures/mockup/demo-data';
import { toAlarmDto } from '../fixtures/mockup/handlers/alarms';
import { fixtureHierarchy } from '../fixtures/mockup/handlers/hierarchy';
import { fixtureDevices } from '../fixtures/mockup/handlers/topology';
import { fixtureOverview } from '../fixtures/mockup/handlers/overview';
import { mockAlarms } from '../alarms';
import { currentMockRole } from './auth';
import { mockHierarchy } from './hierarchy';
import { json, notFound, type MockHandler } from './types';

/** Owner: G3a. GET /topology for the mock engine and, with ?fixture=mockup, for the mockup's demo data. */

const SEVERITY: TopologyQuality[] = ['good', 'bad_value', 'config_error', 'comm_fail'];
const QUALITY: Record<number, TopologyQuality> = {
  0: 'good',
  3: 'bad_value',
  4: 'config_error',
  2: 'comm_fail',
};

interface Source {
  siteId: string;
  devices: Device[];
  overview: Overview;
  hierarchy: HierarchyResponse;
  alarms: AlarmDto[];
}

function source(): Source {
  if (isFixtureMode()) {
    const hierarchy = fixtureHierarchy();
    return {
      siteId: hierarchy.siteId,
      devices: fixtureDevices(),
      overview: fixtureOverview(),
      hierarchy,
      alarms: getMockupData()
        .alarms({ kind: 'alarm' })
        .map((a) => toAlarmDto(a)),
    };
  }
  const hierarchy = mockHierarchy();
  return {
    siteId: hierarchy.siteId,
    devices: engine.listDevices(),
    overview: engine.overview(),
    hierarchy,
    alarms: mockAlarms(),
  };
}

/**
 * The mock has no collector config, so connection types and endpoints are generated from the connection ids
 * the devices carry (cycled through the collector's types, documentation addresses); no names are assumed.
 */
function endpointFor(index: number, type: TopologyConnectionDto['type']) {
  if (type === 'modbus_rtu')
    return { host: null, port: null, serialPort: `COM${index + 3}`, baud: 9600 };
  return {
    host: `192.0.2.${10 + index}`,
    port: type === 'modbus_tcp' ? 502 : 4001,
    serialPort: null,
    baud: null,
  };
}

const FALLBACK_KEY = 'ems.mock.topology';

/**
 * `?mockTopology=fallback` (kept for the tab; `?mockTopology=config` clears it) makes the mock answer like the real
 * API does today: no `connections[]` in the configuration, so every connection is `unknown` with no endpoint.
 */
function fallbackMode(): boolean {
  try {
    const q = new URLSearchParams(location.search).get('mockTopology');
    if (q === 'fallback') sessionStorage.setItem(FALLBACK_KEY, '1');
    else if (q === 'config') sessionStorage.removeItem(FALLBACK_KEY);
    return sessionStorage.getItem(FALLBACK_KEY) === '1';
  } catch {
    return false;
  }
}

// read once at load, before any redirect drops the query string
fallbackMode();

export function mockTopology(): TopologyDto {
  const fallback = fallbackMode();
  const s = source();
  const nowMs = Date.parse(s.overview.generated_at);
  const seeEndpoint = roleAtLeast(currentMockRole(), 'engineer');
  const ov = new Map(s.overview.devices.map((d) => [d.id, d]));
  const nodeOf = new Map<string, string>();
  for (const n of s.hierarchy.nodes)
    if (n.deviceId && !nodeOf.has(n.deviceId)) nodeOf.set(n.deviceId, n.id);
  const now = Date.now();
  const alarmCount = new Map<string, number>();
  for (const a of s.alarms) {
    if (!a.deviceId || !isCountedAd3(a, now)) continue;
    alarmCount.set(a.deviceId, (alarmCount.get(a.deviceId) ?? 0) + 1);
  }

  const byConnection = new Map<string, TopologyDeviceDto[]>();
  let newest = 0;
  for (const d of s.devices) {
    if (!d.enabled) continue; // retired devices are never listed
    const o = ov.get(d.id);
    const lastSeen = o?.last_seen ?? null;
    if (lastSeen) newest = Math.max(newest, Date.parse(lastSeen));
    let worst = -1;
    for (const v of Object.values(o?.values ?? {})) {
      const q = QUALITY[v.quality];
      worst = Math.max(worst, q ? SEVERITY.indexOf(q) : SEVERITY.length - 1);
    }
    const list = byConnection.get(d.connection) ?? [];
    list.push({
      id: d.id,
      name: d.name,
      template: d.template,
      unitId: d.unit_id,
      nodeId: nodeOf.get(d.id) ?? null,
      online: o?.online ?? false,
      lastSeen,
      worstQuality: worst < 0 ? null : SEVERITY[worst]!,
      activeAlarms: alarmCount.get(d.id) ?? 0,
    });
    byConnection.set(d.connection, list);
  }

  const connections: TopologyConnectionDto[] = [...byConnection.keys()].sort().map((id, i) => {
    // the mockup's connections are all Modbus TCP gateways; the engine mock cycles the types to show each line style
    const type = fallback
      ? 'unknown'
      : isFixtureMode()
        ? 'modbus_tcp'
        : TOPOLOGY_CONNECTION_TYPES[i % 3]!;
    const devices = byConnection
      .get(id)!
      .sort((a, b) => a.unitId - b.unitId || a.id.localeCompare(b.id));
    return {
      id,
      type,
      endpoint: seeEndpoint && !fallback ? endpointFor(i, type) : null,
      online: devices.some((d) => d.online),
      devices,
    };
  });

  return {
    siteId: s.siteId,
    generatedAt: s.overview.generated_at,
    source: fallback ? 'devices' : 'config',
    server: { version: 'mock', online: true },
    collector: {
      online: connections.some((c) => c.online),
      lastSeen: newest > 0 ? new Date(Math.min(newest, nowMs)).toISOString() : null,
      configAppliedAt: new Date(nowMs - 86_400_000).toISOString(),
    },
    connections,
  };
}

export const topologyHandler: MockHandler = ({ path, method, url }) => {
  if (path !== '/topology' || method !== 'GET') return undefined;
  const t = mockTopology();
  const siteId = url.searchParams.get('siteId');
  if (siteId && siteId !== t.siteId) return notFound(`site "${siteId}" not found`);
  return json(t);
};
