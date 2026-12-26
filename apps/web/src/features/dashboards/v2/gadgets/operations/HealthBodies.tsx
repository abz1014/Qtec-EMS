import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ALARM_KIND_INFO,
  toSiteIso,
  type AlarmCountsDto,
  type AlarmListResponse,
  type EventsPage,
} from '@qtech-ems/contracts';
import { readPresetColors } from '@/design/charts/presets';
import { noDataText } from '@/design';
import { api, request } from '@/shared/api/client';
import { metersOnlineText } from '@/shared/live/metersOnline';
import { useAlarmCounts, useAlarmPollInterval } from '@/shared/alarms/store';
import { fmtNumber } from '@/shared/lib/format';
import { useLiveOverview } from '@/shared/live/useMeterState';
import { useActiveSite } from '@/shared/site';
import type { V2GadgetProps } from '../registry';
import { Fill } from './chart';
import {
  countedByKind,
  commTimeline,
  commTimelineCounts,
  eventTimeLabel,
  fmtDuration,
  healthColour,
  healthCsv,
  healthRows,
  pointLabel,
} from './model';
import { OpsState, foldState, useDeviceNames, useBodyCsv, useResolvedPeriod } from './shared';
import './operations.css';

/** Bars closer together than this (px) have value labels that run into each other. */
const MIN_BAR_PITCH = 12;
/** The height of the chart that is not bars: its margins and the labels of the value axis (px). */
const CHART_MARGINS = 44;

/** True when the chart has room for a value beside every bar; also while its height is not known yet. */
const barLabelsFit = (height: number, bars: number) =>
  height === 0 || bars === 0 || (height - CHART_MARGINS) / bars >= MIN_BAR_PITCH;

/** The height of an element, followed as it is resized; 0 until it is there. */
function useHeight() {
  const [el, ref] = useState<HTMLElement | null>(null);
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (!el) return;
    const read = () => setHeight(el.clientHeight);
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [ref, height] as const;
}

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
  useBodyCsv(q.data ? { ...healthCsv(rows), filename: 'data-health' } : null);
  const [chartBox, chartHeight] = useHeight();
  const state = foldState([q, devicesQ]);
  if (state?.kind === 'error')
    return <OpsState kind="error" message={state.message} onRetry={state.retry} />;
  if (state?.kind === 'loading' || !q.data) return <OpsState kind="loading" />;
  if (rows.length === 0)
    return (
      <OpsState
        kind="empty"
        message={
          q.data.noData
            ? `${noDataText(q.data.noData)}. ${q.data.noData.message}`
            : q.data.collecting
              ? 'Collecting data'
              : (q.data.reason ?? 'No active meters to report on.')
        }
      />
    );
  const scored = rows.filter((r): r is typeof r & { pct: number } => r.pct !== null);
  const collecting = rows.filter((r) => r.pct === null && !r.noData);
  const noDataRows = rows.filter((r) => r.noData);
  const replaced = rows.filter((r) => r.note);
  // the count is over every enabled meter, as on the other tiles; the chart only has meters with analog readings
  const meters = [...names.keys()];
  const online = meters.filter((id) => live.data?.devices.find((d) => d.id === id)?.online).length;
  const C = readPresetColors();
  const tone = { ok: C.brand, warn: C.med, bad: C.hi } as const;
  return (
    <div className="op-hl">
      <div className="op-total">
        Site health{' '}
        <b>
          {q.data.noData
            ? noDataText(q.data.noData)
            : q.data.pct === null
              ? 'Collecting data'
              : `${fmtNumber(q.data.pct, 0)} %`}
        </b>
        {q.data.noData && <small>{q.data.noData.message}</small>}
        <small>{metersOnlineText(online, meters.length)}</small>
      </div>
      <div className="op-hl-chart" ref={chartBox}>
        <Fill
          preset="hbar"
          ariaLabel="Data health by meter"
          data={{
            categories: scored.map((r) => r.name),
            values: scored.map((r) => +r.pct.toFixed(1)),
            unit: '%',
            colors: scored.map((r) => tone[healthColour(r.pct)]),
            // in a low card the values are read from the tooltip and the CSV
            labels: barLabelsFit(chartHeight, scored.length),
          }}
        />
      </div>
      {noDataRows.length + replaced.length + collecting.length > 0 && (
        <div className="op-hl-notes" role="group" aria-label="Notes on meters" tabIndex={0}>
          {noDataRows.length > 0 && (
            <ul className="op-hl-collecting" aria-label="Meters with no data">
              {noDataRows.map((r) => (
                <li key={r.id}>
                  <span>{r.name}</span> <span>{noDataText(r.noData!)}</span>
                </li>
              ))}
            </ul>
          )}
          {replaced.length > 0 && (
            <ul className="op-hl-collecting" aria-label="Replaced meters">
              {replaced.map((r) => (
                <li key={r.id}>
                  <span>{r.name}</span> <span>{r.note}</span>
                </li>
              ))}
            </ul>
          )}
          {collecting.length > 0 && (
            <ul className="op-hl-collecting" aria-label="Meters still collecting data">
              {collecting.map((r) => (
                <li key={r.id}>
                  <span>{r.name}</span> <span>Collecting data</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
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
const SYSTEM_EVENTS_CAP = 200;
const SYSTEM_EVENT_LABEL = 'System event';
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
  // System events: the device-event feed (GET /events), the one the System Events page lists.
  const sysEvents = useQuery({
    queryKey: ['d3-system-events', siteId ?? null, from] as const,
    queryFn: ({ signal }) =>
      request<EventsPage>('/events', { from, limit: SYSTEM_EVENTS_CAP }, { signal }),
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
      commTimeline(hist.data?.items ?? [], sysEvents.data?.items ?? [], period.now, {
        from: period.current.from,
        to: Math.max(period.current.to, period.now),
      }),
    [hist.data, sysEvents.data, period],
  );
  const truncated = scope === 'comm' && (!!hist.data?.nextCursor || !!sysEvents.data?.nextCursor);
  const nameOf = (a: { deviceId: string | null }) =>
    a.deviceId ? (names.get(a.deviceId) ?? a.deviceId) : 'Site';
  const evMeter = (e: { deviceId: string | null }) =>
    e.deviceId ? (names.get(e.deviceId) ?? e.deviceId) : 'System';
  const items = listed.data?.items ?? [];

  useBodyCsv(
    q.data
      ? scope === 'comm'
        ? {
            headers: ['Time', 'Type', 'Meter', 'Message', 'Duration', 'Active'],
            rows: events.map((e) => [
              eventTimeLabel(e.at),
              e.kind === 'comm' ? ALARM_KIND_INFO.comm_loss.label : SYSTEM_EVENT_LABEL,
              evMeter(e),
              e.text,
              e.durationMs === null ? null : fmtDuration(e.durationMs),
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
  if (state?.kind === 'loading' || !q.data || (scope === 'comm' && sysEvents.isPending))
    return <OpsState kind="loading" />;

  if (scope === 'comm') {
    const { loss, system, longestMs } = commTimelineCounts(events);
    return (
      <div className="op-hl">
        <div className="op-total">
          <b>{loss}</b> communication-loss events, <b>{system}</b> system events
          <small>{loss ? ` longest outage ${fmtDuration(longestMs)}` : ''}</small>
        </div>
        {events.length === 0 ? (
          <div className="op-state">No events in this period.</div>
        ) : (
          <ul className="op-evs" tabIndex={0} aria-label="Communication events">
            {events.map((e) => (
              <li
                key={e.id}
                className={`op-ev ${e.kind === 'system' ? 'info' : e.active ? 'bad' : 'warn'}`}
              >
                <span className="op-ev-dot" />
                <div className="op-ev-t">{eventTimeLabel(e.at)}</div>
                <div className="op-ev-b">
                  <b>{e.kind === 'comm' ? ALARM_KIND_INFO.comm_loss.label : SYSTEM_EVENT_LABEL}</b>{' '}
                  · {evMeter(e)} · {e.text}
                  {e.kind === 'comm' && e.durationMs !== null && (
                    <span className="op-ev-d">
                      {e.active
                        ? `ongoing, ${fmtDuration(e.durationMs)}`
                        : `restored after ${fmtDuration(e.durationMs)}`}
                    </span>
                  )}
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
