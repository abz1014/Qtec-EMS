import type { ReportModel, ReportParams } from '@qtech-ems/contracts';
import { isCountedAd3 } from '../../topology/topology.mapping';
import { ReportError, type ReportRequester, type ReportTemplate } from '../report.model';
import {
  abortable,
  bucketIndex,
  listScope,
  modelShell,
  reportWindow,
  siteDateTimeText,
  type ScopePorts,
} from './report-scope';

/** One alarm occurrence, as the alarm repository holds it, with the texts the port builds from its rule. */
export interface AlarmRow {
  id: string;
  /** '' = a site-wide alarm. */
  deviceId: string;
  priority: 'high' | 'medium' | 'low' | 'info';
  state: 'active' | 'cleared';
  startedAt: Date;
  acknowledgedAt: Date | null;
  shelvedUntil: Date | null;
  suppressed: boolean;
  /** The kind of alarm, as a label ("Voltage unbalance"). */
  type: string;
  message: string;
}

export interface AlarmPage {
  items: AlarmRow[];
  /** Opaque cursor for the next page, null on the last page. */
  next: unknown;
}

export interface AlarmSummaryPorts extends ScopePorts {
  /**
   * One page of `AlarmInstanceRepository.list(siteId, { view: 'all', shelved: 'include', from, deviceIds?, limit,
   * after })`, newest first by last pick-up. `from` bounds the last pick-up, so every alarm raised in the period
   * is in the pages; the template keeps the ones that started inside the period.
   */
  alarmPage(
    q: { siteId: string; from: Date; deviceIds?: string[]; after: unknown },
    signal: AbortSignal,
  ): Promise<AlarmPage>;
}

export const ALARM_LIST_CAP = 300;
/** Most pages one report reads (1000 alarms each). */
export const ALARM_MAX_PAGES = 50;
/** The repository filter takes at most this many device ids; beyond it the template filters in memory. */
const FILTER_DEVICES_MAX = 500;
const PRIORITY_TEXT = { high: 'High', medium: 'Medium', low: 'Low' } as const;
const COLORS = { high: '#da5a5a', medium: '#e6a423', low: '#4f86d9' } as const;
const PRIORITIES = ['high', 'medium', 'low'] as const;

/** The state column: stored state plus acknowledgement (AD-B13), and "shelved" while the shelf runs. */
export function alarmStateText(
  a: Pick<AlarmRow, 'state' | 'acknowledgedAt' | 'shelvedUntil'>,
  now: number,
): string {
  const acked = a.acknowledgedAt !== null;
  const base =
    a.state === 'active'
      ? acked
        ? 'Active (acked)'
        : 'Active'
      : acked
        ? 'Cleared (acked)'
        : 'Cleared (unacked)';
  return a.shelvedUntil !== null && a.shelvedUntil.getTime() > now ? `${base}, shelved` : base;
}

async function build(
  ports: AlarmSummaryPorts,
  params: ReportParams,
  signal: AbortSignal,
  requester?: ReportRequester,
): Promise<ReportModel> {
  const now = ports.now();
  const w = reportWindow(params, now);
  const snap = await abortable(signal, () => ports.hierarchy(params.siteId, signal));
  const scope = listScope(snap, params.sources);
  const explicit = params.sources.length > 0;
  const names = new Map(snap.devices.map((d) => [d.id, d.name]));
  const active = new Set(scope.active.map((d) => d.id));
  const inScope = (a: AlarmRow): boolean =>
    explicit ? active.has(a.deviceId) : !scope.allRetired.has(a.deviceId);

  // Alarms raised in the period: started inside it; `info` and suppressed alarms are not counted (AD-B3).
  const raised: AlarmRow[] = [];
  if (!explicit || active.size > 0) {
    let after: unknown = null;
    for (let page = 0; ; page++) {
      if (page >= ALARM_MAX_PAGES)
        throw new ReportError(
          'There are too many alarms to summarise. Choose a shorter period or fewer sources.',
        );
      const res: AlarmPage = await abortable(signal, () =>
        ports.alarmPage(
          {
            siteId: snap.siteId,
            from: new Date(w.from),
            ...(explicit && active.size <= FILTER_DEVICES_MAX ? { deviceIds: [...active] } : {}),
            after,
          },
          signal,
        ),
      );
      for (const a of res.items) {
        const t = a.startedAt.getTime();
        if (t < w.from || t >= w.to) continue;
        if (a.priority === 'info' || a.suppressed || !inScope(a)) continue;
        raised.push(a);
      }
      if (res.next === null || res.next === undefined || res.items.length === 0) break;
      after = res.next;
    }
  }
  raised.sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime() || (a.id < b.id ? 1 : -1));

  // "Open" figures follow AD-B3 (`isCountedAd3`): active or cleared-unacknowledged, not shelved.
  const counted = (a: AlarmRow): boolean => isCountedAd3(a, now);
  const stillActive = raised.filter((a) => a.state === 'active' && counted(a)).length;
  const unacked = raised.filter((a) => a.acknowledgedAt === null && counted(a)).length;
  const high = raised.filter((a) => a.priority === 'high').length;
  const byType = new Map<string, number>();
  for (const a of raised) byType.set(a.type, (byType.get(a.type) ?? 0) + 1);
  const top = [...byType.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0];

  const shown = w.buckets.map((_, i) => i).filter((i) => (w.buckets[i] as number) <= now);
  const per = { high: shown.map(() => 0), medium: shown.map(() => 0), low: shown.map(() => 0) };
  const slot = new Map(shown.map((bi, k) => [bi, k]));
  for (const a of raised) {
    const k = slot.get(bucketIndex(w.buckets, a.startedAt.getTime()));
    if (k !== undefined && a.priority !== 'info')
      per[a.priority][k] = (per[a.priority][k] as number) + 1;
  }

  const notes = [...w.notes, ...scope.notes];
  if (raised.length > ALARM_LIST_CAP)
    notes.push(`Showing the first ${ALARM_LIST_CAP} of ${raised.length} alarms.`);

  return {
    ...modelShell(
      'Alarm Summary',
      `Alarms raised, ${w.periodText}`,
      snap,
      w,
      scope.sourcesText,
      now,
      requester,
    ),
    kpis: [
      { label: 'Alarms raised', value: String(raised.length), unit: '' },
      { label: 'High priority', value: String(high), unit: '' },
      { label: 'Still active', value: String(stillActive), unit: '' },
      { label: 'Unacknowledged', value: String(unacked), unit: '' },
      {
        label: 'Most frequent',
        value: top ? top[0] : '—',
        unit: '',
        note: top ? `${top[1]} alarm${top[1] === 1 ? '' : 's'}` : null,
      },
    ],
    chart: {
      kind: 'stackedBar',
      categories: shown.map((i) => w.labels[i] as string),
      series: PRIORITIES.map((p) => ({ name: PRIORITY_TEXT[p], data: per[p], color: COLORS[p] })),
      yName: 'Alarms',
    },
    table: {
      headers: ['Time', 'Meter', 'Type', 'Priority', 'Message', 'State'],
      rows: raised
        .slice(0, ALARM_LIST_CAP)
        .map((a) => [
          siteDateTimeText(a.startedAt.getTime()),
          a.deviceId === '' ? 'Site' : (names.get(a.deviceId) ?? a.deviceId),
          a.type,
          a.priority === 'info' ? 'Info' : PRIORITY_TEXT[a.priority],
          a.message,
          alarmStateText(a, now),
        ]),
    },
    subTables: [],
    notes,
  };
}

export const alarmSummaryTemplate: ReportTemplate<AlarmSummaryPorts> = {
  id: 'alarm_summary',
  label: 'Alarm Summary',
  description: 'Alarms raised in the period, by priority and source.',
  build,
};
