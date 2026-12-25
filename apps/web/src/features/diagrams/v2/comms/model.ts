import type {
  TopologyConnectionType,
  TopologyDto,
  TopologyEndpoint,
  TopologyQuality,
} from '@qtech-ems/contracts';
import { fmtSiteDateTime, fmtSiteTime } from '@/shared/lib/time';
import { sinceText } from '../meterlist/model';

/** ok = check, attention = "!", offline = "!" plus hatch and the word "Offline". */
export type CommsStatus = 'ok' | 'attention' | 'offline';
/** Frame state of a connection or the collector (the mockup's ok / warn / bad). */
/** `idle` = a connection with no meters: neutral, it says nothing about the link. */
export type CommsLevel = 'ok' | 'warn' | 'bad' | 'idle';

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
  /** Short tag drawn inside the node (the full wording is in the legend and the tree). */
  typeTag: string;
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
  collector: { level: CommsLevel; sub: string; applied: string };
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

/** In-node tags are short so the connection name keeps its room. */
export const TYPE_TAG: Record<TopologyConnectionType, string> = {
  modbus_tcp: 'Modbus TCP',
  modbus_rtu: 'Modbus RTU',
  modbus_rtu_over_tcp: 'RTU over TCP',
  unknown: 'Type n/a',
};

/**
 * One line style per connection type, drawn on the collector-to-connection link. An offline connection keeps its
 * type style: offline shows as colour plus the "!" icon, the hatch and the word. Only the meter links use the
 * mockup's `6 4` dash for an offline meter.
 */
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

/**
 * The API's `lastSeen` comes from the stored last-good-reading time, so an offline meter normally keeps it.
 * For a meter that has no stored time (silent since before the upgrade's 30-day fill) it still drops to null
 * once every tag's latest row is bad, so page code also remembers the last non-null value per device here.
 */
export function rememberLastSeen(t: TopologyDto, seen: Map<string, number>): void {
  for (const c of t.connections)
    for (const d of c.devices) {
      const ms = d.lastSeen ? Date.parse(d.lastSeen) : NaN;
      if (Number.isFinite(ms) && ms > (seen.get(d.id) ?? 0)) seen.set(d.id, ms);
    }
}

/** An alarm frame as the store keeps it: the change in one meter's counted alarms (AD-B3). */
export interface AlarmTickLike {
  at: number;
  deviceId: string | null;
  was: boolean;
  counted: boolean;
}

/**
 * Per-meter change in counted alarms since the topology snapshot was read (`since`, epoch ms): the alarm frames
 * of the SSE store newer than it. The topology count plus this change is the live count, so an alarm frame moves
 * a meter's count with no topology refetch (the next poll replaces the snapshot and the change starts again).
 */
export function alarmDeltas(
  ticks: readonly AlarmTickLike[],
  since: number,
): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  for (const t of ticks) {
    if (t.deviceId === null || t.at <= since || t.was === t.counted) continue;
    out.set(t.deviceId, (out.get(t.deviceId) ?? 0) + (t.counted ? 1 : -1));
  }
  return out;
}

function deviceOf(
  d: TopologyDto['connections'][number]['devices'][number],
  liveOnline: ReadonlyMap<string, boolean>,
  now: number,
  seen: ReadonlyMap<string, number>,
  alarmDelta: ReadonlyMap<string, number>,
): CommsDevice {
  const activeAlarms = Math.max(0, d.activeAlarms + (alarmDelta.get(d.id) ?? 0));
  const last = d.lastSeen ? Date.parse(d.lastSeen) : NaN;
  const lastSeen = Number.isFinite(last) ? last : (seen.get(d.id) ?? null);
  const quality = d.worstQuality;
  // A meter that answers with only bad_value or config_error data is reachable: it needs attention, it is not
  // offline. comm_fail or no reading at all is offline. The stream reporting a loss always wins.
  const answering = quality === 'bad_value' || quality === 'config_error';
  const streamLost = liveOnline.get(d.id) === false;
  const reachable = !streamLost && (d.online || answering);
  const badData = quality !== null && quality !== 'good';
  const status: CommsStatus = !reachable
    ? 'offline'
    : activeAlarms > 0 || badData
      ? 'attention'
      : 'ok';
  const online = reachable;
  let sub: string;
  if (reachable && d.online)
    sub = `Unit ${d.unitId} · last seen ${lastSeen !== null ? fmtTime(lastSeen, true) : 'just now'}`;
  else if (reachable)
    sub = `Unit ${d.unitId} · ${lastSeen !== null ? `last good ${fmtTime(lastSeen, false)}` : 'no good reading yet'}`;
  else if (lastSeen === null)
    // Rows exist but none is good: the meter was reached (or tried), only the time of its last good reading is unknown.
    sub =
      quality === null
        ? `Unit ${d.unitId} · never connected`
        : `Unit ${d.unitId} · no response (last seen unknown)`;
  else
    sub = `Unit ${d.unitId} · last seen ${fmtTime(lastSeen, false)} (${sinceText(now - lastSeen)} ago)`;
  const tag = !reachable
    ? 'Offline'
    : activeAlarms > 0
      ? `${activeAlarms} ${activeAlarms === 1 ? 'alarm' : 'alarms'}`
      : quality
        ? QUALITY_TAG[quality]
        : '';
  return {
    id: d.id,
    name: d.name,
    unitId: d.unitId,
    online,
    status,
    activeAlarms,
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
  seen: ReadonlyMap<string, number> = new Map(),
  alarmDelta: ReadonlyMap<string, number> = new Map(),
): CommsModel {
  let deviceCount = 0;
  let onlineCount = 0;
  const present = new Set<TopologyConnectionType>();
  const connections: CommsConnection[] = t.connections.map((c) => {
    const devices = c.devices.map((d) => deviceOf(d, liveOnline, now, seen, alarmDelta));
    const on = devices.filter((d) => d.online);
    deviceCount += devices.length;
    onlineCount += on.length;
    present.add(c.type);
    const newest = on.reduce((m, d) => Math.max(m, d.lastSeen ?? 0), 0);
    const level: CommsLevel =
      devices.length === 0
        ? 'idle'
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
      typeTag: TYPE_TAG[c.type],
      endpoint: c.endpoint,
      level,
      online: on.length,
      total: devices.length,
      sub,
      devices,
    };
  });
  const lastSeen = t.collector.lastSeen ? Date.parse(t.collector.lastSeen) : NaN;
  // an empty (idle) connection says nothing about the collector; the API's own collector.online counts as well
  const anyNotOk = connections.some((c) => c.level === 'warn' || c.level === 'bad');
  const collectorLevel: CommsLevel =
    deviceCount > 0 && (onlineCount === 0 || !t.collector.online)
      ? 'bad'
      : anyNotOk
        ? 'warn'
        : 'ok';
  const applied = t.collector.configAppliedAt ? Date.parse(t.collector.configAppliedAt) : NaN;
  return {
    siteId: t.siteId,
    source: t.source,
    server: { version: t.server.version },
    collector: {
      level: collectorLevel,
      applied: Number.isFinite(applied)
        ? `Configuration applied ${fmtSiteDateTime(applied)}`
        : 'No configuration applied yet',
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
  idle: 'no meters',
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
