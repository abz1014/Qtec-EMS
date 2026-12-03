import { FIVE_YEARS_MS, QueryReader } from '../common/query-reader';

export type Query = Record<string, unknown>;

export const MAX_ENERGY_TAGS = 50;
export const GRAINS = ['hour', 'day', 'month'] as const;
export type Grain = (typeof GRAINS)[number];
/** Hourly energy over long spans is large; cap it. */
export const MAX_HOUR_SPAN_MS = 62 * 86_400_000;

export interface TrendQuery {
  from: Date;
  to: Date;
  maxPoints: number;
}

export function parseTrendQuery(q: Query): TrendQuery {
  const r = new QueryReader(q);
  const from = r.instant('from', true);
  const to = r.instant('to', true);
  const maxPoints = r.int('maxPoints', { min: 10, max: 5000, default: 2000 });
  r.range(from, to, FIVE_YEARS_MS, '5 years');
  r.done();
  return { from: from!, to: to!, maxPoints: maxPoints! };
}

export interface EnergyQuery {
  deviceIds: string[];
  tagKeys: string[];
  from: Date;
  to: Date;
  grain: Grain;
}

export function parseEnergyQuery(q: Query): EnergyQuery {
  const r = new QueryReader(q);
  const deviceIds = r.idList('deviceId', MAX_ENERGY_TAGS, true);
  const tagKeys = r.idList('tagKey', MAX_ENERGY_TAGS, true);
  const from = r.instant('from', true);
  const to = r.instant('to', true);
  const grain = r.oneOf('grain', GRAINS, true);
  r.range(from, to, FIVE_YEARS_MS, '5 years');
  if (r.ok && grain === 'hour' && to!.getTime() - from!.getTime() > MAX_HOUR_SPAN_MS) {
    r.fail('time span must not exceed 62 days for grain=hour');
  }
  if (r.ok && deviceIds.length * tagKeys.length > MAX_ENERGY_TAGS) {
    r.fail(`deviceId x tagKey combinations must not exceed ${MAX_ENERGY_TAGS}`);
  }
  r.done();
  return { deviceIds, tagKeys, from: from!, to: to!, grain: grain! };
}

export interface EventsQuery {
  deviceId?: string;
  kind?: string;
  from?: Date;
  to?: Date;
  limit: number;
  cursor?: EventCursor;
}

export interface EventCursor {
  time: string; // microsecond-precision UTC text, see formatEventTime in events.service
  id: string;
}

const CURSOR_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function encodeCursor(c: EventCursor): string {
  return Buffer.from(JSON.stringify([c.time, c.id]), 'utf8').toString('base64url');
}

/** Returns null for anything that is not a well-formed cursor produced by encodeCursor. */
export function decodeCursor(text: string): EventCursor | null {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(text)) return null;
  try {
    const v: unknown = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    if (!Array.isArray(v) || v.length !== 2) return null;
    const [time, id] = v as unknown[];
    if (typeof time !== 'string' || typeof id !== 'string') return null;
    if (!CURSOR_TIME_RE.test(time) || !UUID_RE.test(id)) return null;
    return { time, id };
  } catch {
    return null;
  }
}

export function parseEventsQuery(q: Query): EventsQuery {
  const r = new QueryReader(q);
  const deviceId = r.id('deviceId', false);
  const kind = r.id('kind', false);
  const from = r.instant('from', false);
  const to = r.instant('to', false);
  const limit = r.int('limit', { min: 1, max: 500, default: 100 });
  r.range(from, to, Number.MAX_SAFE_INTEGER, '');
  let cursor: EventCursor | undefined;
  const rawCursor = q.cursor;
  if (rawCursor !== undefined && rawCursor !== '') {
    const c = typeof rawCursor === 'string' ? decodeCursor(rawCursor) : null;
    if (c) cursor = c;
    else r.fail('cursor is invalid');
  }
  r.done();
  return { deviceId, kind, from, to, limit: limit!, cursor };
}

export const MAX_DATA_HEALTH_SPAN_MS = 31 * 86_400_000;

export interface DataHealthQuery {
  siteId?: string;
  from: Date;
  to: Date;
}

export function parseDataHealthQuery(q: Query): DataHealthQuery {
  const r = new QueryReader(q);
  // TODO(A10): accept nodeId and resolve it to its device set via HierarchyRepository.
  if (q.nodeId !== undefined) r.fail('nodeId is not supported yet (hierarchy arrives in A10)');
  const siteId = r.id('siteId', false);
  const from = r.instant('from', true);
  const to = r.instant('to', true);
  r.range(from, to, MAX_DATA_HEALTH_SPAN_MS, '31 days');
  r.done();
  return { siteId, from: from!, to: to! };
}
