import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ALARM_KIND_INFO,
  toSiteIso,
  type AlarmCountsDto,
  type AlarmListResponse,
} from '@qtech-ems/contracts';
import { readPresetColors } from '@/design/charts/presets';
import { api, request } from '@/shared/api/client';
import { useAlarmCounts, useAlarmPollInterval } from '@/shared/alarms/store';
import { fmtNumber } from '@/shared/lib/format';
import { useLiveOverview } from '@/shared/live/useMeterState';
import { useActiveSite } from '@/shared/site';
import type { V2GadgetProps } from '../registry';
import { Fill } from './chart';
import {
  countedByKind,
  commEvents,
  fmtDuration,
  healthColour,
  healthRows,
  pointLabel,
} from './model';
import { OpsState, foldState, useDeviceNames, useBodyCsv, useResolvedPeriod } from './shared';
import './operations.css';

/** Data health of every active meter over the period, worst first (mockup "Data Health by Meter"). */
export function FleetHealthBody({ doc, period: preset }: V2GadgetProps) {
  const period = useResolvedPeriod(doc, preset, 'last_30d');
  const { siteId } = useActiveSite();
  const { names, query: devicesQ } = useDeviceNames();
  const live = useLiveOverview(30_000);
  const from = toSiteIso(period.current.from);
  const to = toSiteIso(Math.min(period.current.to, period.now));
  const q = useQuery({
    queryKey: ['d3-data-health', siteId ?? null, from, to] as const,
    queryFn: ({ signal }) => api.dataHealth({ from, to, ...(siteId ? { siteId } : {}) }, signal),
    refetchInterval: 60_000,
  });
  const rows = useMemo(() => healthRows(q.data?.devices ?? [], names), [q.data, names]);
  useBodyCsv(
    q.data
      ? {
          headers: ['Meter', 'Data health %'],
          rows: rows.map((r) => [r.name, +r.pct.toFixed(2)]),
          filename: 'data-health',
        }
      : null,
  );
  const state = foldState([q, devicesQ]);
  if (state?.kind === 'error')
    return <OpsState kind="error" message={state.message} onRetry={state.retry} />;
  if (state?.kind === 'loading' || !q.data) return <OpsState kind="loading" />;
  if (rows.length === 0)
    return <OpsState kind="empty" message={q.data.reason ?? 'No active meters to report on.'} />;
  const online = rows.filter((r) => live.data?.devices.find((d) => d.id === r.id)?.online).length;
  const C = readPresetColors();
  const tone = { ok: C.brand, warn: C.med, bad: C.hi } as const;
  return (
    <div className="op-hl">
      <div className="op-total">
        Site health <b>{fmtNumber(q.data.pct, 0)} %</b>
        <small>
          {online} of {rows.length} active meters online now
        </small>
      </div>
      <div className="op-hl-chart">
        <Fill
          preset="hbar"
          ariaLabel="Data health by meter"
          data={{
            categories: rows.map((r) => r.name),
            values: rows.map((r) => +r.pct.toFixed(1)),
            unit: '%',
            colors: rows.map((r) => tone[healthColour(r.pct)]),
          }}
        />
      </div>
    </div>
  );
}

const PRIORITY_LABEL: Record<string, string> = {
  info: 'Info',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

const kindLabel = (k: string): string =>
  (ALARM_KIND_INFO as Record<string, { label: string } | undefined>)[k]?.label ?? k;

/** Newest alarms read for the communication timeline; the card says so when there are more. */
const COMM_HISTORY_CAP = 200;
/** Page size of each alarm view read for the by-kind summary. */
const ALARM_LIST_CAP = 100;

/**
 * `scope: 'comm'` lists communication-loss events of the period only (mockup "Communication Events"), newest
 * first, from the latest {@link COMM_HISTORY_CAP} records. `all` is the current state, not the period, counted
 * per AD-B3 (active, or cleared but unacknowledged; shelved and suppressed excluded): priority tiles come from
 * `GET /alarms/counts`; by kind, from the union of the `active` and `unacked` views of `GET /alarms`
 * (cleared-unacknowledged alarms are only in the latter), kept to the AD-B3 set by `countedByKind`.
 */
export function AlarmSummaryBody({ doc, period: preset }: V2GadgetProps) {
  const scope = doc.options?.['scope'] === 'comm' ? 'comm' : 'all';
  const groupBy = doc.options?.['groupBy'] === 'kind' ? 'kind' : 'priority';
  const period = useResolvedPeriod(doc, preset, 'last_30d');
  const { siteId } = useActiveSite();
  const { names, query: devicesQ } = useDeviceNames();
  const from = toSiteIso(period.current.from);
  const hist = useQuery({
    queryKey: ['d3-alarms', siteId ?? null, from] as const,
    queryFn: ({ signal }) =>
      api.alarmHistory(
        {
          ...(siteId ? { siteId } : {}),
          from,
          limit: COMM_HISTORY_CAP,
          kind: 'comm_loss',
        },
        signal,
      ),
    enabled: !!siteId && scope === 'comm',
    refetchInterval: 30_000,
  });
  const sseCounts = useAlarmCounts();
  const poll = useAlarmPollInterval();
  const counts = useQuery({
    queryKey: ['d3-alarm-counts', siteId ?? null] as const,
    queryFn: ({ signal }) =>
      request<AlarmCountsDto>('/alarms/counts', siteId ? { siteId } : undefined, { signal }),
    // the SSE store pushes the counts: ask only until its first frame, or while the stream is down
    enabled: scope === 'all' && groupBy === 'priority' && sseCounts === null,
    refetchInterval: poll,
  });
  const listed = useQuery({
    queryKey: ['d3-alarm-list', siteId ?? null] as const,
    queryFn: async ({ signal }) => {
      const get = (view: 'active' | 'unacked') =>
        request<AlarmListResponse>(
          '/alarms',
          { view, shelved: 'exclude', limit: ALARM_LIST_CAP, ...(siteId ? { siteId } : {}) },
          { signal },
        );
      const [a, u] = await Promise.all([get('active'), get('unacked')]);
      const byId = new Map([...a.items, ...u.items].map((x) => [x.id, x]));
      return { items: [...byId.values()], truncated: !!a.nextCursor || !!u.nextCursor };
    },
    enabled: scope === 'all' && groupBy === 'kind',
    refetchInterval: poll,
  });
  const c = sseCounts ?? counts.data;
  const q =
    scope === 'comm'
      ? hist
      : groupBy === 'kind'
        ? listed
        : sseCounts
          ? { ...counts, data: sseCounts, isPending: false, isError: false }
          : counts;
  const events = useMemo(
    () =>
      commEvents(
        (hist.data?.items ?? []).filter((a) => {
          const t = Date.parse(a.startedAt);
          return t >= period.current.from && t < Math.max(period.current.to, period.now);
        }),
        period.now,
      ),
    [hist.data, period],
  );
  const truncated = scope === 'comm' && !!hist.data?.nextCursor;
  const nameOf = (a: { deviceId: string | null }) =>
    a.deviceId ? (names.get(a.deviceId) ?? a.deviceId) : 'Site';
  const items = listed.data?.items ?? [];

  useBodyCsv(
    q.data
      ? scope === 'comm'
        ? {
            headers: ['Time', 'Type', 'Meter', 'Duration', 'Active'],
            rows: events.map((e) => [
              pointLabel(e.at, '1m'),
              ALARM_KIND_INFO.comm_loss.label,
              nameOf(e),
              fmtDuration(e.durationMs),
              e.active ? 'yes' : 'no',
            ]),
            filename: 'communication-events',
          }
        : {
            headers: ['Time', 'Kind', 'Priority', 'Meter', 'State', 'Acknowledged'],
            rows: items.map((a) => [
              pointLabel(Date.parse(a.startedAt), '1m'),
              kindLabel(a.kind),
              PRIORITY_LABEL[a.priority],
              nameOf(a),
              a.state,
              a.acknowledgedAt ? 'yes' : 'no',
            ]),
            filename: 'alarm-summary',
          }
      : null,
  );

  const state = foldState([q, devicesQ]);
  if (state?.kind === 'error')
    return <OpsState kind="error" message={state.message} onRetry={state.retry} />;
  if (state?.kind === 'loading' || !q.data) return <OpsState kind="loading" />;

  if (scope === 'comm') {
    const loss = events.length;
    const longest = events.reduce((m, e) => Math.max(m, e.durationMs), 0);
    return (
      <div className="op-hl">
        <div className="op-total">
          <b>{loss}</b> communication-loss events
          <small>{loss ? `longest outage ${fmtDuration(longest)}` : ''}</small>
        </div>
        {loss === 0 ? (
          <div className="op-state">No events in this period.</div>
        ) : (
          <ul className="op-evs" tabIndex={0} aria-label="Communication events">
            {events.map((e) => (
              <li key={e.id} className={`op-ev ${e.active ? 'bad' : 'warn'}`}>
                <span className="op-ev-dot" />
                <div className="op-ev-t">{pointLabel(e.at, '1m')}</div>
                <div className="op-ev-b">
                  <b>{ALARM_KIND_INFO.comm_loss.label}</b> · {nameOf(e)}{' '}
                  <span className="op-ev-d">
                    {e.active
                      ? `ongoing, ${fmtDuration(e.durationMs)}`
                      : `restored after ${fmtDuration(e.durationMs)}`}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
        {truncated && (
          <p className="op-note">
            Showing the latest {COMM_HISTORY_CAP} records; older events are not listed.
          </p>
        )}
      </div>
    );
  }

  const kinds = countedByKind(items);
  const groups = new Map<string, number>();
  if (groupBy === 'priority') {
    groups.set('High', c?.high ?? 0);
    groups.set('Medium', c?.medium ?? 0);
    groups.set('Low', c?.low ?? 0);
  } else {
    for (const [k, n] of kinds) groups.set(kindLabel(k), n);
  }
  const total =
    groupBy === 'priority'
      ? (c?.high ?? 0) + (c?.medium ?? 0) + (c?.low ?? 0)
      : [...groups.values()].reduce((x, y) => x + y, 0);
  const order = groupBy === 'priority' ? ['High', 'Medium', 'Low'] : [...groups.keys()].sort();
  return (
    <div className="op-hl">
      <div className="op-total">
        <b>{total}</b> alarms active or unacknowledged
      </div>
      <div className="op-tiles op-tiles-3">
        {order.map((k) => (
          <div key={k} className="op-tile">
            <div className="op-tl">{k}</div>
            <div className="op-tv">{groups.get(k) ?? 0}</div>
          </div>
        ))}
      </div>
      {groupBy === 'kind' && listed.data?.truncated && (
        <p className="op-note">
          Showing the latest {ALARM_LIST_CAP} per view; older alarms are not counted.
        </p>
      )}
    </div>
  );
}
