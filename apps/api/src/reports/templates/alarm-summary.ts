import { metersBefore, type ReportModel, type ReportParams } from '@qtech-ems/contracts';
import {
  inDeviceTimes,
  placeIndex,
  placeTimes,
  raisedBeforeReplaced,
} from '../../alarms/alarm-places';
import { isCountedAd3 } from '../../topology/topology.mapping';
import type { ReportRequester, ReportTemplate } from '../report.model';
import {
  abortable,
  bucketIndex,
  listScope,
  modelShell,
  requestedIds,
  retiredSet,
  snapshotForWindow,
  soleRetiredDevice,
  reportWindowFor,
  siteDateTimeText,
  type AlarmPage,
  type AlarmRow,
  type ReportDataPorts,
} from './report-scope';

export const ALARM_LIST_CAP = 300;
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
        : 'Cleared';
  return a.shelvedUntil !== null && a.shelvedUntil.getTime() > now ? `${base}, shelved` : base;
}

async function build(
  ports: ReportDataPorts,
  params: ReportParams,
  signal: AbortSignal,
  requester?: ReportRequester,
): Promise<ReportModel> {
  const now = ports.now();
  const w = await reportWindowFor(ports, params, now, signal);
  const all = await abortable(signal, () => ports.hierarchy(params.siteId, signal));
  // F-11, owner answer 81: a retired meter with a date counts what it raised before that date. Not one outside the
  // tree (answer 88). Asked for alone, a retired meter shows its own alarms as before.
  const sole = soleRetiredDevice(all, retiredSet(all), requestedIds(all, params.sources));
  // F-11: a place also counts what its earlier meters raised while they were there
  const links = (await abortable(signal, async () => ports.places?.(all.siteId, signal))) ?? [];
  const places = placeIndex(links);
  // A replaced meter dated no later than its change, or in a period that ends before the change, has nothing of its
  // own to count: it stays retired, so that the report goes on naming it.
  const changedAt = (id: string): number => {
    const link = places.endedBy.get(id);
    return link ? new Date(link.oldEndAt).getTime() : -Infinity;
  };
  const retired = all.retired.map((r) =>
    r.retiredAt && (Date.parse(r.retiredAt) <= changedAt(r.id) || changedAt(r.id) >= w.to)
      ? { ...r, retiredAt: null }
      : r,
  );
  const snap = sole === undefined ? snapshotForWindow({ ...all, retired }, w.from, w.to) : all;
  const until = snap.countedUntil ?? {};
  const beforeDate = (a: AlarmRow): boolean =>
    a.startedAt.getTime() < (until[a.deviceId] ?? Infinity);
  // an old meter chosen together with its place is not left out: it is in the place's figures
  const partOf = new Map(
    [...places.startedBy.keys()]
      .filter((id) => !places.endedBy.has(id))
      .flatMap((id) => metersBefore(id, places.live).map((old) => [old, id] as const)),
  );
  const scope = listScope({ ...snap, partOf }, params.sources);
  const explicit = params.sources.length > 0;
  const names = new Map(snap.devices.map((d) => [d.id, d.name]));
  const active = new Set(scope.active.map((d) => d.id));
  const placed = new Set(snap.nodes.map((n) => n.deviceId));
  const standing = (id: string): boolean =>
    placed.has(id) && snap.devices.some((d) => d.id === id && d.enabled);
  const times = (explicit ? placeTimes([...active], links, standing) : []).map((t) => {
    const end = until[t.deviceId];
    return end === undefined || t.to ? t : { ...t, to: new Date(end) };
  });
  const wanted = [...new Set(times.map((t) => t.deviceId))];
  const inScope = (a: AlarmRow): boolean =>
    explicit
      ? inDeviceTimes(
          times,
          a.deviceId,
          a.startedAt,
          a.state === 'active' || a.acknowledgedAt === null,
        )
      : (!scope.allRetired.has(a.deviceId) && beforeDate(a)) ||
        raisedBeforeReplaced(a.deviceId, a.startedAt, places);

  // Alarms raised in the period: started inside it (the port reads only those); `info` and suppressed alarms are
  // not counted (AD-B3).
  const raised: AlarmRow[] = [];
  if (!explicit || active.size > 0) {
    let after: unknown = null;
    for (;;) {
      const res: AlarmPage = await abortable(signal, () =>
        ports.alarmPage(
          {
            siteId: snap.siteId,
            from: new Date(w.from),
            to: new Date(w.to),
            ...(explicit && wanted.length <= FILTER_DEVICES_MAX ? { deviceIds: wanted } : {}),
            after,
          },
          signal,
        ),
      );
      for (const a of res.items) {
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

export const alarmSummaryTemplate: ReportTemplate<ReportDataPorts> = {
  id: 'alarm_summary',
  label: 'Alarm Summary',
  description: 'Alarms raised in the period, by priority and source.',
  build,
};
