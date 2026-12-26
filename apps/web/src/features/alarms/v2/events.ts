import type { EventItem } from '@qtech-ems/contracts';
import type { AlarmV2Dto } from './contract';
import { fmtDateTime } from './model';
import { isHousekeeping, isPartialOffline, kindMeta } from '@/features/events/model';

export interface SystemEvent {
  /** Epoch ms. */
  t: number;
  cat: string;
  /** Dot colour class of the mockup timeline: '' | fail | ok | cfg | svc. */
  dot: '' | 'fail' | 'ok' | 'cfg' | 'svc';
  text: string;
}

const KIND_CAT: Record<string, [string, SystemEvent['dot'], string]> = {
  counter_reset: ['Counter reset', 'cfg', 'Meter counter reset detected'],
  watchdog_restart: ['Watchdog', 'fail', 'Collector watchdog restarted polling'],
  service_start: ['Service', 'svc', 'Collector service started'],
  service_stop: ['Service', 'svc', 'Collector service stopped'],
  config_changed: ['Configuration', 'cfg', 'Configuration changed'],
  config_error: ['Configuration', 'fail', 'Meter configuration error'],
  block_split: ['Data', 'ok', 'Read block split'],
  data_gap: ['Data', 'ok', 'Data gap repaired'],
  partial_read: ['Data', '', 'Partial read'],
  partial_read_restored: ['Data', 'ok', 'All registers reading'],
  user_session: ['User session', '', 'User session'],
  report_generated: ['Report', '', 'Report generated'],
  backup: ['Backup', 'ok', 'Backup completed'],
};

/** Events of the device-event feed. Communication events are left out: the communication alarms carry them. */
export function eventsFromFeed(items: readonly EventItem[]): SystemEvent[] {
  return items
    .filter((e) => e.kind !== 'comm_fail' && e.kind !== 'comm_restored')
    .filter((e) => !isHousekeeping(e))
    .map((e) => {
      const [cat, dot, base]: [string, SystemEvent['dot'], string] = isPartialOffline(e)
        ? ['Data', '', kindMeta(e.kind, e.detail).label]
        : (KIND_CAT[e.kind] ?? ['System', '', e.kind.replace(/_/g, ' ')]);
      const msg = e.detail?.['message'];
      const text =
        typeof msg === 'string' && msg ? msg : e.deviceId ? `${base} (${e.deviceId})` : base;
      return { t: Date.parse(e.time), cat, dot, text };
    });
}

/** The alarm waits its delay before it is raised, so the device event it belongs to is older; never by more than this. */
const EVENT_MATCH_MS = 10 * 60_000;

/**
 * Time of the device event (`comm_fail` or `comm_restored`) behind an alarm moment: the newest one of that meter
 * at or before `at`, within `EVENT_MATCH_MS`, not yet used for another alarm. null when there is none.
 */
function eventTime(
  feed: readonly EventItem[],
  kind: string,
  deviceId: string | null,
  at: number,
  used: Set<string>,
  notBefore = -Infinity,
): number | null {
  if (!deviceId || !Number.isFinite(at)) return null;
  let best: EventItem | null = null;
  let bestT = -Infinity;
  for (const e of feed) {
    if (e.kind !== kind || e.deviceId !== deviceId || used.has(e.id)) continue;
    const t = Date.parse(e.time);
    if (t <= at && t >= notBefore && at - t <= EVENT_MATCH_MS && t > bestT) {
      best = e;
      bestT = t;
    }
  }
  if (!best) return null;
  used.add(best.id);
  return bestT;
}

/**
 * True when a cleared alarm did not end because the condition did: the API stamps `detail.clearReason` (rule or
 * meter removed, closed at start-up). Rows written before that (X3Q-P3-02: `detail` `{}`) are told apart by the
 * system acknowledgement the start-up close leaves ("closed at start-up: ...").
 */
function closedWithoutRecovery(
  a: Pick<AlarmV2Dto, 'detail' | 'ackNote' | 'acknowledgedBy' | 'acknowledgedAt' | 'clearedAt'>,
): boolean {
  const reason = a.detail?.['clearReason'];
  if (typeof reason === 'string' && reason !== '') return true;
  // the start-up close acknowledges at the very instant it clears; a user named "system" cannot match that
  return (
    a.acknowledgedBy === 'system' &&
    (a.ackNote ?? '').startsWith('closed at start-up') &&
    a.acknowledgedAt !== null &&
    a.acknowledgedAt === a.clearedAt
  );
}

/**
 * "Communication failed" and, when it cleared, "Communication restored" for each communication-loss alarm. The
 * time is the meter's own `comm_fail` / `comm_restored` event when the feed has it (the alarm is raised after its
 * delay), else the alarm's. An alarm cleared because its rule or meter went away (`clearReason`, a retired meter)
 * did not come back: it gets no "restored" line (X3Q-P2R-06, -07).
 */
export function eventsFromCommAlarms(
  items: readonly AlarmV2Dto[],
  feed: readonly EventItem[] = [],
): SystemEvent[] {
  const out: SystemEvent[] = [];
  const used = new Set<string>();
  for (const a of items) {
    if ((a.ruleType || a.kind) !== 'comm_loss') continue;
    const name = a.deviceName ?? a.deviceId ?? 'meter';
    const started = Date.parse(a.startedAt);
    out.push({
      t: eventTime(feed, 'comm_fail', a.deviceId, started, used) ?? started,
      cat: 'Communication',
      dot: 'fail',
      text: `Communication failed: ${name}`,
    });
    if (a.state === 'cleared' && a.clearedAt && a.detail?.['clearReason'] === 'meter_replaced') {
      out.push({
        t: Date.parse(a.clearedAt),
        cat: 'Communication',
        dot: 'cfg',
        text: `Meter replaced: ${name}`,
      });
    }
    if (a.state === 'cleared' && a.clearedAt && !closedWithoutRecovery(a)) {
      const cleared = Date.parse(a.clearedAt);
      out.push({
        t: eventTime(feed, 'comm_restored', a.deviceId, cleared, used, started) ?? cleared,
        cat: 'Communication',
        dot: 'ok',
        text: `Communication restored: ${name}`,
      });
    }
  }
  return out;
}

export const mergeEvents = (...lists: SystemEvent[][]): SystemEvent[] =>
  lists
    .flat()
    .filter((e) => Number.isFinite(e.t))
    .sort((a, b) => b.t - a.t);

export const eventsCsv = (list: readonly SystemEvent[]): string[][] =>
  list.map((e) => [fmtDateTime(e.t), e.cat, e.text]);
