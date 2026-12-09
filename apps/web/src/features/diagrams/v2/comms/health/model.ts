import type { AlarmWriteStats, Health } from '@qtech-ems/contracts';
import type { CommsLevel, CommsModel } from '../model';

/** ok = check, warn = amber "!", bad = red "!", unknown = a dash (nothing to report). */
export type HealthState = 'ok' | 'warn' | 'bad' | 'unknown';

/** Every state is shown as an icon and a word, never colour alone. */
export const STATE_WORD: Record<HealthState, string> = {
  ok: 'OK',
  warn: 'Attention',
  bad: 'Problem',
  unknown: 'Unknown',
};

export interface HealthItem {
  id: string;
  label: string;
  state: HealthState;
  /** One short line: what is true now. */
  text: string;
}

export interface HealthCounter {
  key: keyof AlarmWriteStats;
  label: string;
  value: number;
  state: HealthState;
  hint: string;
}

/** A queue longer than this is a backlog: the engine writes slower than alarms arrive. */
export const QUEUE_BACKLOG = 50;

const COUNTERS: Array<{
  key: keyof AlarmWriteStats;
  label: string;
  hint: string;
  state: (v: number) => HealthState;
}> = [
  {
    key: 'queued',
    label: 'Queued',
    hint: 'Alarm writes waiting for the database',
    state: (v) => (v > QUEUE_BACKLOG ? 'warn' : 'ok'),
  },
  {
    key: 'coalesced',
    label: 'Merged',
    hint: 'State changes merged into a write that was already waiting',
    state: () => 'ok',
  },
  {
    key: 'extremesMerged',
    label: 'Peaks merged',
    hint: 'New peaks that did not get a history row of their own',
    state: () => 'ok',
  },
  {
    key: 'dropped',
    label: 'Dropped',
    hint: 'Writes lost when the queue was full',
    state: (v) => (v > 0 ? 'bad' : 'ok'),
  },
  {
    key: 'deadLetters',
    label: 'Given up',
    hint: 'Writes abandoned after the retries ran out',
    state: (v) => (v > 0 ? 'bad' : 'ok'),
  },
];

/** The counter labels, for a body that carries no `alarmWrites` (an older API). */
export const COUNTER_LABELS: readonly string[] = COUNTERS.map((c) => c.label);

const count = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;

/** `/health` `alarmWrites` as display counters; null when the engine is not running (the field is absent). */
export function mapAlarmWrites(
  stats: Partial<AlarmWriteStats> | undefined,
): HealthCounter[] | null {
  if (!stats) return null;
  return COUNTERS.map((c) => {
    const value = count(stats[c.key]);
    return { key: c.key, label: c.label, value, state: c.state(value), hint: c.hint };
  });
}

/** The worst of the states (bad > warn > ok > unknown); unknown only when nothing is known. */
export function worstState(states: readonly HealthState[]): HealthState {
  for (const s of ['bad', 'warn', 'ok'] as const) if (states.includes(s)) return s;
  return 'unknown';
}

const LEVEL_STATE: Record<CommsLevel, HealthState> = {
  ok: 'ok',
  warn: 'warn',
  bad: 'bad',
  idle: 'unknown',
};

export interface SystemAlarmLike {
  kind: string;
  state: string;
  acknowledgedAt?: string | null;
}

/** Open communication-loss and stale-value alarms: active, or cleared and not yet acknowledged. */
export function countSystemAlarms(items: readonly SystemAlarmLike[] | undefined): {
  commLoss: number;
  stale: number;
} {
  const out = { commLoss: 0, stale: 0 };
  for (const a of items ?? []) {
    const open = a.state === 'active' || (a.state === 'cleared' && !a.acknowledgedAt);
    if (!open) continue;
    if (a.kind === 'comm_loss') out.commLoss += 1;
    else if (a.kind === 'stale') out.stale += 1;
  }
  return out;
}

export interface HealthInput {
  /** `/health`, undefined while loading. */
  health: Health | undefined;
  healthError: boolean;
  /** The live stream of this browser: connecting, live or down. */
  stream: 'connecting' | 'live' | 'down';
  comms: CommsModel;
  alarms: readonly SystemAlarmLike[] | undefined;
  alarmsError: boolean;
  /** More alarms exist than the list holds: the counts are a floor. */
  alarmsMore: boolean;
}

export interface HealthModel {
  overall: HealthState;
  items: HealthItem[];
  counters: HealthCounter[] | null;
  alarms: { commLoss: number; stale: number; known: boolean; atLeast: boolean };
  offline: Array<{ id: string; name: string; connection: string; since: string }>;
}

/** The System Health panel's content: counts and states only, never a host name, port or credential. */
export function buildHealthModel(i: HealthInput): HealthModel {
  const h = i.health;
  const server: HealthItem = i.healthError
    ? { id: 'server', label: 'Server', state: 'bad', text: 'Health could not be read' }
    : !h
      ? { id: 'server', label: 'Server', state: 'unknown', text: 'Reading health' }
      : h.status === 'ok' && h.db === 'up'
        ? { id: 'server', label: 'Server', state: 'ok', text: 'Running, database reachable' }
        : { id: 'server', label: 'Server', state: 'bad', text: 'Database not reachable' };
  const upstream: HealthItem = !h
    ? { id: 'upstream', label: 'Upstream', state: 'unknown', text: 'Not known' }
    : h.live === 'up'
      ? { id: 'upstream', label: 'Upstream', state: 'ok', text: 'Live data source up' }
      : { id: 'upstream', label: 'Upstream', state: 'bad', text: 'Live data source down' };
  const live: HealthItem =
    i.stream === 'live'
      ? { id: 'live', label: 'Live stream', state: 'ok', text: 'Receiving live updates' }
      : i.stream === 'connecting'
        ? { id: 'live', label: 'Live stream', state: 'unknown', text: 'Connecting' }
        : { id: 'live', label: 'Live stream', state: 'warn', text: 'Down, polling instead' };
  const c = i.comms.collector;
  const collector: HealthItem = {
    id: 'collector',
    label: 'Collector',
    state: LEVEL_STATE[c.level],
    text:
      c.level === 'idle'
        ? 'No meters configured'
        : `${c.level === 'ok' ? 'Online' : c.level === 'warn' ? 'Some meters offline' : 'Offline'}: ${c.sub}`,
  };
  const sys = countSystemAlarms(i.alarms);
  const offline = i.comms.connections.flatMap((conn) =>
    conn.devices
      .filter((d) => d.status === 'offline')
      .map((d) => ({ id: d.id, name: d.name, connection: conn.id, since: d.sub })),
  );
  const items = [server, upstream, live, collector];
  const known = i.alarms !== undefined && !i.alarmsError;
  const alarmState: HealthState = !known ? 'unknown' : sys.commLoss + sys.stale > 0 ? 'warn' : 'ok';
  return {
    overall: worstState([
      ...items.map((x) => x.state),
      alarmState,
      ...(offline.length ? ['warn' as const] : []),
    ]),
    items,
    counters: mapAlarmWrites(h?.alarmWrites),
    alarms: { ...sys, known, atLeast: i.alarmsMore },
    offline,
  };
}
