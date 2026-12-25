import type {
  Role,
  TopologyConnectionDto,
  TopologyConnectionType,
  TopologyDeviceDto,
  TopologyDto,
  TopologyEndpoint,
  TopologyQuality,
} from '@qtech-ems/contracts';
import { TOPOLOGY_CONNECTION_TYPES, roleAtLeast } from '@qtech-ems/contracts';
import {
  lastSeenMs,
  type DeviceRecord,
  type LastGoodRecord,
  type LatestRecord,
} from '../history/history.repository';

/** Minimum role that sees host, port and serial port. */
export const ENDPOINT_ROLE: Role = 'engineer';
export const canSeeEndpoint = (role: Role): boolean => roleAtLeast(role, ENDPOINT_ROLE);

/** The subset of an alarm instance the AD-B3 rule needs. */
export interface CountableAlarm {
  priority?: string;
  state: string;
  acknowledgedAt?: Date | null;
  shelvedUntil?: Date | null;
  suppressed?: boolean;
}

/**
 * AD-B3 (same rule as apps/web/src/shared/alarms/counts.ts `isCountedAd3`): active, or returned to normal and
 * unacknowledged; never suppressed; not shelved; `info` is its own bucket and does not count.
 */
export function isCountedAd3(a: CountableAlarm, now = Date.now()): boolean {
  if (a.priority === 'info') return false;
  const active = a.state === 'active';
  const rtnUnacked = a.state === 'cleared' && !a.acknowledgedAt;
  if (!active && !rtnUnacked) return false;
  if (a.suppressed) return false;
  return !(a.shelvedUntil && a.shelvedUntil.getTime() > now);
}

/** A connection as the newest config revision describes it. Only these fields are ever read from the spec. */
export interface SpecConnection {
  id: string;
  type: TopologyConnectionType;
  host: string | null;
  port: number | null;
  serialPort: string | null;
  baud: number | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Field lookup tolerant of the collector's Go-style (`SerialPort`) and yaml-style (`serial_port`) keys. */
function pick(o: Record<string, unknown>, ...names: string[]): unknown {
  const lower = new Map(Object.keys(o).map((k) => [k.toLowerCase().replace(/_/g, ''), k]));
  for (const n of names) {
    const k = lower.get(n.toLowerCase().replace(/_/g, ''));
    if (k !== undefined) return o[k];
  }
  return undefined;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * `connections[]` of a config_revision spec, whitelisting id, type, host, port, serial port and baud only
 * (`password_env`, database settings and everything else never leave this function). Null when the spec has
 * no usable `connections[]`.
 */
export function parseSpecConnections(spec: unknown): SpecConnection[] | null {
  if (!isObj(spec)) return null;
  const raw = pick(spec, 'connections');
  if (!Array.isArray(raw)) return null;
  const out: SpecConnection[] = [];
  for (const c of raw) {
    if (!isObj(c)) continue;
    const id = str(pick(c, 'id'));
    if (!id) continue;
    const t = str(pick(c, 'type'));
    out.push({
      id,
      type: (TOPOLOGY_CONNECTION_TYPES as readonly string[]).includes(t ?? '')
        ? (t as TopologyConnectionType)
        : 'unknown',
      host: str(pick(c, 'host')),
      port: num(pick(c, 'port')),
      serialPort: str(pick(c, 'serial_port')),
      baud: num(pick(c, 'baud')),
    });
  }
  return out.length > 0 ? out : null;
}

const QUALITY: Record<number, TopologyQuality> = {
  0: 'good',
  3: 'bad_value',
  4: 'config_error',
  2: 'comm_fail',
};
const SEVERITY: TopologyQuality[] = ['good', 'bad_value', 'config_error', 'comm_fail'];

/** Worst of the given stored quality codes (0 good, 2 comm_fail, 3 bad_value, 4 config_error); null when none. */
export function worstQuality(codes: readonly number[]): TopologyQuality | null {
  let worst = -1;
  for (const c of codes) {
    const q = QUALITY[c];
    const s = q ? SEVERITY.indexOf(q) : SEVERITY.indexOf('comm_fail');
    if (s > worst) worst = s;
  }
  return worst < 0 ? null : SEVERITY[worst]!;
}

export interface BuildInput {
  siteId: string;
  now: Date;
  version: string;
  onlineThresholdMs: number;
  role: Role;
  /** Devices of the site (retired ones may be present; they are dropped). */
  devices: readonly DeviceRecord[];
  /** Device id to hierarchy node id. */
  nodeOfDevice: ReadonlyMap<string, string>;
  latest: readonly LatestRecord[];
  /** Stored last-good-reading times (device_last_good). */
  lastGood: readonly LastGoodRecord[];
  /** Counted-alarm tally per device id (already filtered by `isCountedAd3`). */
  alarmsByDevice: ReadonlyMap<string, number>;
  /** Connections of the newest config revision, null when it has none. */
  specConnections: SpecConnection[] | null;
  configAppliedAt: Date | null;
}

function endpointOf(c: SpecConnection | undefined, visible: boolean): TopologyEndpoint | null {
  if (!c || !visible) return null;
  if (c.host === null && c.port === null && c.serialPort === null && c.baud === null) return null;
  return { host: c.host, port: c.port, serialPort: c.serialPort, baud: c.baud };
}

export function buildTopology(i: BuildInput): TopologyDto {
  const nowMs = i.now.getTime();
  const rows = new Map<string, LatestRecord[]>();
  for (const r of i.latest) {
    const l = rows.get(r.device_id) ?? [];
    l.push(r);
    rows.set(r.device_id, l);
  }
  const stored = new Map(i.lastGood.map((r) => [r.device_id, r]));
  const visible = canSeeEndpoint(i.role);

  const devicesOf = new Map<string, TopologyDeviceDto[]>();
  let newest = 0;
  for (const d of i.devices) {
    if (!d.enabled) continue; // retired devices are never listed
    const recs = rows.get(d.id) ?? [];
    let lastGood = 0;
    for (const r of recs) if (r.quality === 0) lastGood = Math.max(lastGood, r.time.getTime());
    newest = Math.max(newest, lastGood);
    const seen = lastSeenMs(lastGood, stored.get(d.id));
    const dto: TopologyDeviceDto = {
      id: d.id,
      name: d.name,
      template: d.template,
      unitId: d.unit_id,
      nodeId: i.nodeOfDevice.get(d.id) ?? null,
      online: lastGood > 0 && nowMs - lastGood <= i.onlineThresholdMs,
      lastSeen: seen > 0 ? new Date(seen).toISOString() : null,
      worstQuality: worstQuality(recs.map((r) => r.quality)),
      activeAlarms: i.alarmsByDevice.get(d.id) ?? 0,
    };
    const list = devicesOf.get(d.connection) ?? [];
    list.push(dto);
    devicesOf.set(d.connection, list);
  }

  const spec = i.specConnections;
  const byId = new Map((spec ?? []).map((c) => [c.id, c]));
  // With a spec every configured connection is listed (even an empty one); without, only those devices use.
  const ids = new Set<string>([...(spec ?? []).map((c) => c.id), ...devicesOf.keys()]);
  const connections: TopologyConnectionDto[] = [...ids].sort().map((id) => {
    const devices = (devicesOf.get(id) ?? []).sort(
      (a, b) => a.unitId - b.unitId || (a.id < b.id ? -1 : 1),
    );
    const c = byId.get(id);
    return {
      id,
      type: c?.type ?? 'unknown',
      endpoint: endpointOf(c, visible),
      online: devices.some((d) => d.online),
      devices,
    };
  });

  return {
    siteId: i.siteId,
    generatedAt: i.now.toISOString(),
    source: spec ? 'config' : 'devices',
    server: { version: i.version, online: true },
    collector: {
      online: newest > 0 && nowMs - newest <= i.onlineThresholdMs,
      lastSeen: newest > 0 ? new Date(newest).toISOString() : null,
      configAppliedAt: i.configAppliedAt ? i.configAppliedAt.toISOString() : null,
    },
    connections,
  };
}
