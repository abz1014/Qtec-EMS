import type { EventItem } from '@qtech-ems/contracts';
import type { AlarmV2Dto } from './contract';
import { fmtDateTime } from './model';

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
  block_split: ['Data', 'ok', 'Read block split'],
  data_gap: ['Data', 'ok', 'Data gap repaired'],
  user_session: ['User session', '', 'User session'],
  report_generated: ['Report', '', 'Report generated'],
  backup: ['Backup', 'ok', 'Backup completed'],
};

/** Events of the device-event feed. Communication events are left out: the communication alarms carry them. */
export function eventsFromFeed(items: readonly EventItem[]): SystemEvent[] {
  return items
    .filter((e) => e.kind !== 'comm_fail' && e.kind !== 'comm_restored')
    .map((e) => {
      const [cat, dot, base] = KIND_CAT[e.kind] ?? [
        'System',
        '' as const,
        e.kind.replace(/_/g, ' '),
      ];
      const msg = e.detail?.['message'];
      const text =
        typeof msg === 'string' && msg ? msg : e.deviceId ? `${base} (${e.deviceId})` : base;
      return { t: Date.parse(e.time), cat, dot, text };
    });
}

/** "Communication failed" and, when it cleared, "Communication restored" for each communication-loss alarm. */
export function eventsFromCommAlarms(items: readonly AlarmV2Dto[]): SystemEvent[] {
  const out: SystemEvent[] = [];
  for (const a of items) {
    if ((a.ruleType || a.kind) !== 'comm_loss') continue;
    const name = a.deviceName ?? a.deviceId ?? 'meter';
    out.push({
      t: Date.parse(a.startedAt),
      cat: 'Communication',
      dot: 'fail',
      text: `Communication failed: ${name}`,
    });
    if (a.state === 'cleared' && a.clearedAt)
      out.push({
        t: Date.parse(a.clearedAt),
        cat: 'Communication',
        dot: 'ok',
        text: `Communication restored: ${name}`,
      });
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
