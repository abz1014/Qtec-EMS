import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ALARM_KIND_INFO, toSiteIso, type AlarmPriority } from '@qtech-ems/contracts';
import { readPresetColors } from '@/design/charts/presets';
import { api } from '@/shared/api/client';
import { useActiveAlarms } from '@/shared/api/queries';
import { fmtNumber } from '@/shared/lib/format';
import { useLiveOverview } from '@/shared/live/useMeterState';
import { useActiveSite } from '@/shared/site';
import type { V2GadgetProps } from '../registry';
import { Fill } from './chart';
import { chartText, commEvents, fmtDuration, healthColour, healthRows, pointLabel } from './model';
import { OpsState, foldState, useDeviceNames, usePublishCsv, useResolvedPeriod } from './shared';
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
  usePublishCsv(
    doc.id,
    preset,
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
            categories: rows.map((r) => chartText(r.name)),
            values: rows.map((r) => +r.pct.toFixed(1)),
            unit: '%',
            colors: rows.map((r) => tone[healthColour(r.pct)]),
          }}
        />
      </div>
    </div>
  );
}

const PRIORITY_LABEL: Record<AlarmPriority, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

/** Newest alarms read for the communication timeline; the card says so when there are more. */
const COMM_HISTORY_CAP = 200;

/**
 * `scope: 'comm'` lists communication-loss events of the period only (mockup "Communication Events"), newest
 * first, from the latest {@link COMM_HISTORY_CAP} records. `all` is the current state from `GET /alarms/active`
 * (counts follow AD-B3: active, or cleared but unacknowledged; shelved and suppressed alarms are excluded once
 * the B1.10 records exist), so it does not depend on the period.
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
  const active = useActiveAlarms(scope === 'all' ? siteId : undefined);
  const q = scope === 'comm' ? hist : active;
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
  const items = active.data?.items ?? [];

  usePublishCsv(
    doc.id,
    preset,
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
              ALARM_KIND_INFO[a.kind]?.label ?? a.kind,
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

  const c = active.data!.counts;
  const total = c.high + c.medium + c.low;
  const groups = new Map<string, number>();
  if (groupBy === 'priority') {
    groups.set('High', c.high);
    groups.set('Medium', c.medium);
    groups.set('Low', c.low);
  } else {
    for (const a of items) {
      const k = ALARM_KIND_INFO[a.kind]?.label ?? a.kind;
      groups.set(k, (groups.get(k) ?? 0) + 1);
    }
  }
  const order = groupBy === 'priority' ? ['High', 'Medium', 'Low'] : [...groups.keys()].sort();
  return (
    <div className="op-hl">
      <div className="op-total">
        <b>{groupBy === 'priority' ? total : items.length}</b> alarms active or unacknowledged
      </div>
      <div className="op-tiles op-tiles-3">
        {order.map((k) => (
          <div key={k} className="op-tile">
            <div className="op-tl">{k}</div>
            <div className="op-tv">{groups.get(k) ?? 0}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
