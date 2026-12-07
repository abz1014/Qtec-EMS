import type {
  TopologyConnectionType,
  TopologyDto,
  TopologyEndpoint,
  TopologyQuality,
} from '@qtech-ems/contracts';
import { fmtSiteTime } from '@/shared/lib/time';
import { sinceText } from '../meterlist/model';

/** ok = check, attention = "!", offline = "!" plus hatch and the word "Offline". */
export type CommsStatus = 'ok' | 'attention' | 'offline';
/** Frame state of a connection or the collector (the mockup's ok / warn / bad). */
export type CommsLevel = 'ok' | 'warn' | 'bad';

export interface CommsDevice {
  id: string;
  name: string;
  unitId: number;
  online: boolean;
  status: CommsStatus;
  activeAlarms: number;
  quality: TopologyQuality | null;
  lastSeen: number | null;
  /** Second line of the node. */
  sub: string;
  /** Short word shown in the node and read by screen readers: "Offline", "2 alarms", "Bad value" or "". */
  tag: string;
}

export interface CommsConnection {
  id: string;
  type: TopologyConnectionType;
  typeLabel: string;
  endpoint: TopologyEndpoint | null;
  level: CommsLevel;
  online: number;
  total: number;
  sub: string;
  devices: CommsDevice[];
}

export interface CommsModel {
  siteId: string;
  source: TopologyDto['source'];
  server: { version: string };
  collector: { level: CommsLevel; sub: string };
  connections: CommsConnection[];
  deviceCount: number;
  onlineCount: number;
  /** Connection types that appear, in contract order (the legend lists these). */
  types: TopologyConnectionType[];
}

export const TYPE_LABEL: Record<TopologyConnectionType, string> = {
  modbus_tcp: 'Modbus TCP',
  modbus_rtu: 'Modbus RTU',
  modbus_rtu_over_tcp: 'RTU over TCP',
  unknown: 'Type not reported',
};

/** One line style per connection type. Offline meter links keep the mockup's `6 4` dash on top of this. */
export const TYPE_DASH: Record<TopologyConnectionType, string> = {
  modbus_tcp: '',
  modbus_rtu: '2 4',
  modbus_rtu_over_tcp: '10 3 2 3',
  unknown: '12 5',
};

const QUALITY_TAG: Record<TopologyQuality, string> = {
  good: '',
  bad_value: 'Bad value',
  config_error: 'Config error',
  comm_fail: 'Comm issue',
};

export const endpointText = (e: TopologyEndpoint | null): string => {
  if (!e) return '';
  if (e.serialPort) return `${e.serialPort}${e.baud ? ` at ${e.baud} baud` : ''}`;
  if (e.host) return `${e.host}${e.port ? `:${e.port}` : ''}`;
  return '';
};

const fmtTime = (ms: number, sec: boolean) => fmtSiteTime(ms, sec);

function deviceOf(
  d: TopologyDto['connections'][number]['devices'][number],
  liveOnline: ReadonlyMap<string, boolean>,
  now: number,
): CommsDevice {
  // Both sources must agree: the stream reports a loss at once, the topology is the API's own window.
  const online = d.online && liveOnline.get(d.id) !== false;
  const last = d.lastSeen ? Date.parse(d.lastSeen) : NaN;
  const lastSeen = Number.isFinite(last) ? last : null;
  const quality = d.worstQuality;
  const badData = quality !== null && quality !== 'good';
  const status: CommsStatus = !online
    ? 'offline'
    : d.activeAlarms > 0 || badData
      ? 'attention'
      : 'ok';
  let sub: string;
  if (online)
    sub = `Unit ${d.unitId} · last seen ${lastSeen !== null ? fmtTime(lastSeen, true) : 'just now'}`;
  else if (lastSeen === null) sub = `Unit ${d.unitId} · never connected`;
  else
    sub = `Unit ${d.unitId} · last seen ${fmtTime(lastSeen, false)} (${sinceText(now - lastSeen)} ago)`;
  const tag = !online
    ? 'Offline'
    : d.activeAlarms > 0
      ? `${d.activeAlarms} ${d.activeAlarms === 1 ? 'alarm' : 'alarms'}`
      : quality
        ? QUALITY_TAG[quality]
        : '';
  return {
    id: d.id,
    name: d.name,
    unitId: d.unitId,
    online,
    status,
    activeAlarms: d.activeAlarms,
    quality,
    lastSeen,
    sub,
    tag,
  };
}

/**
 * The page model: the API topology with the live stream's online flag merged in. Meter-agnostic: names, ids and
 * counts all come from the data. `liveOnline` holds only the devices the stream has reported on.
 */
export function buildCommsModel(
  t: TopologyDto,
  liveOnline: ReadonlyMap<string, boolean>,
  now: number,
): CommsModel {
  let deviceCount = 0;
  let onlineCount = 0;
  const present = new Set<TopologyConnectionType>();
  const connections: CommsConnection[] = t.connections.map((c) => {
    const devices = c.devices.map((d) => deviceOf(d, liveOnline, now));
    const on = devices.filter((d) => d.online);
    deviceCount += devices.length;
    onlineCount += on.length;
    present.add(c.type);
    const newest = on.reduce((m, d) => Math.max(m, d.lastSeen ?? 0), 0);
    const level: CommsLevel =
      devices.length === 0
        ? 'warn'
        : on.length === devices.length
          ? 'ok'
          : on.length === 0
            ? 'bad'
            : 'warn';
    const sub =
      devices.length === 0
        ? 'No meters on this connection'
        : `${on.length} of ${devices.length} meters · ${newest > 0 ? fmtTime(newest, true) : 'no data'}`;
    return {
      id: c.id,
      type: c.type,
      typeLabel: TYPE_LABEL[c.type],
      endpoint: c.endpoint,
      level,
      online: on.length,
      total: devices.length,
      sub,
      devices,
    };
  });
  const lastSeen = t.collector.lastSeen ? Date.parse(t.collector.lastSeen) : NaN;
  const anyNotOk = connections.some((c) => c.level !== 'ok');
  const collectorLevel: CommsLevel =
    deviceCount > 0 && onlineCount === 0 ? 'bad' : anyNotOk ? 'warn' : 'ok';
  return {
    siteId: t.siteId,
    source: t.source,
    server: { version: t.server.version },
    collector: {
      level: collectorLevel,
      sub: `${onlineCount} of ${deviceCount} meters · ${Number.isFinite(lastSeen) ? fmtTime(lastSeen, true) : 'no data'}`,
    },
    connections,
    deviceCount,
    onlineCount,
    types: [...present].sort(
      (a, b) =>
        ['modbus_tcp', 'modbus_rtu', 'modbus_rtu_over_tcp', 'unknown'].indexOf(a) -
        ['modbus_tcp', 'modbus_rtu', 'modbus_rtu_over_tcp', 'unknown'].indexOf(b),
    ),
  };
}

export const LEVEL_WORD: Record<CommsLevel, string> = {
  ok: 'online',
  warn: 'degraded',
  bad: 'offline',
};

export const STATUS_WORD: Record<CommsStatus, string> = {
  ok: 'online',
  attention: 'online, needs attention',
  offline: 'offline',
};

/** "Name, offline, Unit 3 ..." for screen readers. */
export function deviceLabel(d: CommsDevice): string {
  return `${d.name}, ${STATUS_WORD[d.status]}${d.tag && d.status === 'attention' ? ` (${d.tag})` : ''}, ${d.sub}. Open device page`;
}

export function connectionLabel(c: CommsConnection): string {
  return `Connection ${c.id}, ${c.typeLabel}, ${LEVEL_WORD[c.level]}, ${c.total ? `${c.online} of ${c.total} meters online` : 'no meters'}`;
}
