import { useMemo, useState } from 'react';
import { useGadgetCsv } from '@/design/gadget';
import { Link, useNavigate } from 'react-router-dom';
import { useDataHealth, useDevices, useTodayEnergy, useTodayLabel } from '@/shared/api/queries';
import { metersOnlineText } from '@/shared/live/metersOnline';
import { useActiveAlarmsByDevice } from '@/features/alarms/v2/hooks';
import { useSystemHealthAlarms } from '@/features/diagrams/v2/comms/health/api';
import { useActiveSite } from '@/shared/site';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { useLiveOverview } from '@/shared/live/useMeterState';
import { fmtSiteTime } from '@/shared/lib/time';
import type { V2GadgetProps } from '../registry';
import {
  buildStatus,
  healthAlarmsByDevice,
  type HealthMark,
  devicesBelow,
  dateTimeYear,
  sortStatus,
  type StatusKey,
  type StatusRow,
} from './model';
import { PlantState, csvNum, num } from './shared';
import './plant.css';

interface Col {
  k: StatusKey;
  h: string;
  num?: boolean;
  td: (r: StatusRow) => React.ReactNode;
}

const seen = (r: StatusRow) => {
  if (!r.lastSeen) return '—';
  const t = Date.parse(r.lastSeen);
  return r.state === 'offline' ? dateTimeYear(t) : fmtSiteTime(t, true);
};

const MARK_WORD: Record<'open' | 'ok', string> = { open: 'Open', ok: 'Clear' };

const csvMark = (m: HealthMark | undefined) => (m ? MARK_WORD[m] : '');

const csvRow = (r: StatusRow) => [
  r.state,
  r.name,
  r.parent,
  r.lastSeen ? dateTimeYear(Date.parse(r.lastSeen)) : null,
  csvNum(r.kW, 1),
  csvNum(r.V, 1),
  csvNum(r.A, 1),
  csvNum(r.PF, 2),
  csvNum(r.Hz, 2),
  csvNum(r.kWh, 0),
  csvNum(r.dq, 1),
  r.alarms ?? '',
];

/** Maximize detail (DEV-014): text for every state, a dash when it is not known. */
const mark = (m: HealthMark | undefined) =>
  m ? <span className={`pl-mark ${m}`}>{MARK_WORD[m]}</span> : '—';

const COLS: Col[] = [
  {
    k: 'state',
    h: 'State',
    td: (r) => (
      <>
        <span className={`pl-dot ${r.state}`} title={r.state} />
        <span className="pl-state">{r.state}</span>
      </>
    ),
  },
  {
    k: 'name',
    h: 'Meter',
    td: (r) => (
      <Link to={`/diagrams/device/${encodeURIComponent(r.id)}`}>
        <b>{r.name}</b>
      </Link>
    ),
  },
  { k: 'parent', h: 'Parent', td: (r) => r.parent },
  { k: 'seen', h: 'Last seen', num: true, td: seen },
  { k: 'kw', h: 'kW', num: true, td: (r) => num(r.kW, 1) },
  { k: 'v', h: 'V L-L', num: true, td: (r) => num(r.V, 1) },
  { k: 'a', h: 'A avg', num: true, td: (r) => num(r.A, 1) },
  { k: 'pf', h: 'PF', num: true, td: (r) => num(r.PF, 2) },
  { k: 'hz', h: 'Hz', num: true, td: (r) => num(r.Hz, 2) },
  { k: 'kwh', h: 'kWh today', num: true, td: (r) => num(r.kWh, 0) },
  { k: 'dq', h: 'Data quality %', num: true, td: (r) => num(r.dq, 1) },
  {
    k: 'al',
    h: 'Active alarms',
    num: true,
    td: (r) =>
      r.alarms === null ? '—' : r.alarms ? <span className="pl-alm">{r.alarms}</span> : '0',
  },
];

/** The two columns of the Maximize detail: the meter's open communication-loss and stale-value alarms. */
const HEALTH_COLS: Col[] = [
  { k: 'comm', h: 'Comm alarm', td: (r) => mark(r.comm) },
  { k: 'stale', h: 'Stale alarm', td: (r) => mark(r.stale) },
];

/** Live meter status table: state, last seen, live values, kWh since the production day start, data quality, alarms. */
export function DeviceStatusBody({ doc, sources, maximized }: V2GadgetProps) {
  const navigate = useNavigate();
  const [sort, setSort] = useState<{ key: StatusKey; dir: 1 | -1 }>({ key: 'name', dir: 1 });
  const devices = useDevices();
  const overview = useLiveOverview(5_000);
  const h = useHierarchy();
  const health = useDataHealth();
  const today = useTodayEnergy();
  const alarms = useActiveAlarmsByDevice();
  const { siteId } = useActiveSite();
  // The card is the mockup's; the comm and stale state is read only for the Maximize detail.
  const sysAlarms = useSystemHealthAlarms(siteId, maximized);
  const todayText = useTodayLabel().toLowerCase(); // "today (since 06:00)": the production day of the site
  const cols = (maximized ? [...COLS, ...HEALTH_COLS] : COLS).map((c) =>
    c.k === 'kwh' ? { ...c, h: `kWh ${todayText}` } : c,
  );
  const healthAlarms = useMemo(
    () =>
      !maximized || sysAlarms.isError || !sysAlarms.data
        ? null
        : {
            byDevice: healthAlarmsByDevice(sysAlarms.data.items, sysAlarms.dataUpdatedAt),
            partial: !!sysAlarms.data.nextCursor,
          },
    [maximized, sysAlarms.data, sysAlarms.isError, sysAlarms.dataUpdatedAt],
  );

  const rows = useMemo(() => {
    if (!devices.data || !overview.data || alarms.isPending) return null;
    const idx = h.index;
    const parentOf = new Map<string, string>();
    if (idx)
      for (const n of idx.byId.values()) {
        if (!n.deviceId) continue;
        // the node it hangs under (a transformer shows as the incomer's parent); the site itself is no parent
        const p = n.parentId ? idx.byId.get(n.parentId) : undefined;
        if (p && p.kind !== 'site') parentOf.set(n.deviceId, p.name);
      }
    // no sources = every meter (a status list is not a total); a picked area lists every meter below it
    const want =
      doc.sources.length === 0 || !idx
        ? null
        : devicesBelow(
            (sources.groups ?? []).map((g) => g.selectionId),
            idx.children,
            (id) => idx.byId.get(id),
          );
    return buildStatus({
      devices: devices.data.filter((d) => d.enabled && (want === null || want.has(d.id))),
      overview: overview.data.devices,
      today,
      health: health.data?.devices ?? [],
      parentOf,
      alarmsByDevice: alarms.isError || !alarms.data ? null : alarms.data,
      healthAlarms,
    });
  }, [
    devices.data,
    overview.data,
    h.index,
    alarms.data,
    alarms.isError,
    alarms.isPending,
    doc.sources.length,
    sources.groups,
    today,
    health.data,
    healthAlarms,
  ]);

  const sorted = useMemo(() => (rows ? sortStatus(rows, sort.key, sort.dir) : []), [rows, sort]);

  const csv = useMemo(
    () =>
      rows
        ? {
            headers: [
              'State',
              'Meter',
              'Parent',
              'Last seen',
              'kW',
              'V L-L',
              'A avg',
              'PF',
              'Hz',
              `kWh ${todayText}`,
              'Data quality %',
              'Active alarms',
              ...(maximized ? ['Comm alarm', 'Stale alarm'] : []),
            ],
            rows: sorted.map((r) => [
              ...csvRow(r),
              ...(maximized ? [csvMark(r.comm), csvMark(r.stale)] : []),
            ]),
            // on screen an unknown comm or stale state is a dash; the CSV keeps its blank
            ...(maximized
              ? {
                  screenRows: sorted.map((r) => [
                    ...csvRow(r),
                    r.comm ? MARK_WORD[r.comm] : '—',
                    r.stale ? MARK_WORD[r.stale] : '—',
                  ]),
                }
              : {}),
            filename: 'meter-status',
          }
        : null,
    [rows, sorted, maximized, todayText],
  );
  useGadgetCsv(csv);

  if (devices.isError || overview.isError)
    return (
      <PlantState
        kind="error"
        message="Meter status could not be loaded."
        onRetry={() => {
          void devices.refetch();
          void overview.refetch();
        }}
      />
    );
  if (!rows) return <PlantState kind="loading" />;
  if (rows.length === 0)
    return <PlantState kind="empty" message="No meters match this gadget’s sources." />;

  const on = rows.filter((r) => r.online).length;
  const al = rows.filter((r) => r.state === 'alarm').length;
  const updated = overview.dataUpdatedAt ? fmtSiteTime(overview.dataUpdatedAt, true) : '—';
  return (
    <div className="pl-st">
      <div className="pl-st-sum" role="status">
        <span className="pl-dot online" />
        <b>{metersOnlineText(on, rows.length)}</b> &middot; <span className="pl-dot offline" />
        <b>{rows.length - on}</b> offline &middot; <span className="pl-dot alarm" />
        <b>{alarms.isError ? '—' : al}</b> in alarm <em>Live, updated {updated} (PKT)</em>
        {(alarms.isError || health.isError || (maximized && sysAlarms.isError)) && (
          <em role="alert">
            {' '}
            Unavailable:{' '}
            {[
              alarms.isError && 'alarms',
              health.isError && 'data quality',
              maximized && sysAlarms.isError && 'comm and stale alarms',
            ]
              .filter(Boolean)
              .join(', ')}
            .
          </em>
        )}
      </div>
      <div className="pl-st-wrap">
        <table className="pl-tbl">
          <thead>
            <tr>
              {cols.map((c) => {
                const active = sort.key === c.k;
                return (
                  <th
                    key={c.k}
                    className={c.num ? 'num' : ''}
                    scope="col"
                    aria-sort={active ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'}
                  >
                    <button
                      type="button"
                      className="pl-th"
                      aria-label={`Sort by ${c.h}`}
                      onClick={() =>
                        setSort((s) =>
                          s.key === c.k
                            ? { key: c.k, dir: s.dir === 1 ? -1 : 1 }
                            : { key: c.k, dir: 1 },
                        )
                      }
                    >
                      {c.h}
                      <span className="pl-arr" aria-hidden="true">
                        {active ? (sort.dir > 0 ? '▲' : '▼') : ''}
                      </span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr
                key={r.id}
                className={`pl-row ${r.state}`}
                data-id={r.id}
                onClick={(e) => {
                  if (!(e.target as HTMLElement).closest('a'))
                    void navigate(`/diagrams/device/${encodeURIComponent(r.id)}`);
                }}
              >
                {cols.map((c) => (
                  <td key={c.k} className={c.num ? 'num' : ''} data-k={c.k}>
                    {c.td(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
