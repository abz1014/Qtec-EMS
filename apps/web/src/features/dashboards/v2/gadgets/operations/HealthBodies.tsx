import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ALARM_KIND_INFO,
  toSiteIso,
  type AlarmDto,
  type AlarmPriority,
} from '@qtech-ems/contracts';
import { readPresetColors } from '@/design/charts/presets';
import { api } from '@/shared/api/client';
import { fmtNumber } from '@/shared/lib/format';
import { useLiveOverview } from '@/shared/live/useMeterState';
import { useActiveSite } from '@/shared/site';
import type { V2GadgetProps } from '../registry';
import { Fill } from './chart';
import {
  chartText,
  commEvents,
  countsAsAlarm,
  fmtDuration,
  healthColour,
  healthRows,
  pointLabel,
} from './model';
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

/**
 * Alarms of the period. `scope: 'comm'` lists communication-loss events only (mockup "Communication Events");
 * `all` counts alarms per priority or kind the AD-B3 way: active, or cleared but not yet acknowledged.
 */
export function AlarmSummaryBody({ doc, period: preset }: V2GadgetProps) {
  const scope = doc.options?.['scope'] === 'comm' ? 'comm' : 'all';
  const groupBy = doc.options?.['groupBy'] === 'kind' ? 'kind' : 'priority';
  const period = useResolvedPeriod(doc, preset, 'last_30d');
  const { siteId } = useActiveSite();
  const { names, query: devicesQ } = useDeviceNames();
  const from = toSiteIso(period.current.from);
  const q = useQuery({
    queryKey: ['d3-alarms', siteId ?? null, scope, from] as const,
    queryFn: ({ signal }) =>
      api.alarmHistory(
        {
          ...(siteId ? { siteId } : {}),
          from,
          limit: 200,
          ...(scope === 'comm' ? { kind: 'comm_loss' } : {}),
        },
        signal,
      ),
    enabled: !!siteId,
    refetchInterval: 30_000,
  });
  const items = useMemo<AlarmDto[]>(
    () =>
      (q.data?.items ?? []).filter((a) => {
        const t = Date.parse(a.startedAt);
        return t >= period.current.from && t < Math.max(period.current.to, period.now);
      }),
    [q.data, period],
  );
  const events = useMemo(() => commEvents(items, period.now), [items, period.now]);
  const nameOf = (a: { deviceId: string | null }) =>
    a.deviceId ? (names.get(a.deviceId) ?? a.deviceId) : 'Site';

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
            rows: items
              .filter(countsAsAlarm)
              .map((a) => [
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
      </div>
    );
  }

  const counted = items.filter(countsAsAlarm);
  const groups = new Map<string, number>();
  for (const a of counted) {
    const k =
      groupBy === 'kind' ? (ALARM_KIND_INFO[a.kind]?.label ?? a.kind) : PRIORITY_LABEL[a.priority];
    groups.set(k, (groups.get(k) ?? 0) + 1);
  }
  const order = groupBy === 'priority' ? Object.values(PRIORITY_LABEL) : [...groups.keys()].sort();
  return (
    <div className="op-hl">
      <div className="op-total">
        <b>{counted.length}</b> alarms active or unacknowledged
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
