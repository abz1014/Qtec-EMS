import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { EChart } from '@/design/charts';
import { useNow } from '../../useNow';
import { AlarmDrawer } from '../AlarmDrawer';
import type { AlarmV2Dto } from '../contract';
import {
  PRIORITY_LABEL,
  PRIORITY_LETTER,
  alarmMessage,
  fmtDuration,
  fmtIsoDateTime,
  kindLabel,
} from '../model';
import { useIncident, useIncidentAlarms } from './api';
import {
  buildRows,
  buildTimelineOption,
  incidentDuration,
  meterCount,
  relStart,
  timelineHeight,
} from './model';

/** Timeline of one incident: one row per device, one bar per alarm; the table below carries the same data. */
export function IncidentDetail({ id }: { id: string }) {
  const now = useNow(30_000);
  const inc = useIncident(id);
  const al = useIncidentAlarms(inc.data?.alarmIds);
  const [grouped, setGrouped] = useState(false);
  const [open, setOpen] = useState<AlarmV2Dto | null>(null);
  const fromChart = useRef(false);
  const chartBox = useRef<HTMLDivElement>(null);
  // The canvas has no focusable bar: after a bar click, hand focus back to the chart group on close.
  useEffect(() => {
    if (open === null && fromChart.current) {
      fromChart.current = false;
      chartBox.current?.focus();
    }
  }, [open]);
  const rows = useMemo(() => buildRows(al.alarms, grouped), [al.alarms, grouped]);
  const flat = useMemo(() => rows.flatMap((r) => r.alarms), [rows]);
  const i = inc.data;
  const summary = i
    ? `${i.title}: ${meterCount(i.deviceCount)}, ${i.alarmCount} alarms, ${PRIORITY_LABEL[i.maxPriority]} priority`
    : 'Incident timeline';
  const option = useMemo(
    () => (flat.length ? buildTimelineOption(rows, grouped, now, summary) : null),
    [rows, flat.length, grouped, now, summary],
  );

  if (inc.isPending)
    return (
      <div className="alarms-empty" aria-busy="true">
        Loading incident...
      </div>
    );
  if (inc.isError || !i)
    return (
      <div className="alarms-empty" role="alert">
        Could not load this incident.{' '}
        <Link className="alarms-lnk-inline" to="/alarms/incidents">
          Back to incidents
        </Link>
      </div>
    );

  return (
    <div className="alarms-wrap inc-wrap">
      <div className="alarms-bar">
        <Link className="alarms-btn inc-back" to="/alarms/incidents">
          Back to incidents
        </Link>
        <span className={`alarms-pri ${PRIORITY_LETTER[i.maxPriority]}`}>
          {PRIORITY_LETTER[i.maxPriority]}
        </span>
        <strong className="inc-h">{i.title}</strong>
        <span className="alarms-grow" />
        <button
          type="button"
          className={`alarms-chip${grouped ? ' on' : ''}`}
          aria-pressed={grouped}
          onClick={() => setGrouped((g) => !g)}
        >
          Group by source
        </button>
      </div>
      <p className="alarms-count inc-sub">
        {meterCount(i.deviceCount)}, {i.alarmCount} alarm{i.alarmCount === 1 ? '' : 's'}. Started{' '}
        {relStart(i.startedAt, now)}. Duration {incidentDuration(i, now)}.
      </p>
      <div className="alarms-scroll inc-body">
        {al.pending && flat.length === 0 ? (
          <div className="alarms-empty" aria-busy="true">
            Loading alarms...
          </div>
        ) : al.failedCount > 0 && al.alarms.length === 0 ? (
          <div className="alarms-empty" role="alert">
            Could not load the alarms of this incident.
          </div>
        ) : (
          <>
            {option && (
              <div
                className="inc-chart"
                role="group"
                aria-label="Incident timeline"
                tabIndex={-1}
                ref={chartBox}
              >
                <EChart
                  option={option}
                  height={timelineHeight(rows.length)}
                  onEvents={{
                    click: (p) => {
                      const k = (p as { dataIndex?: number }).dataIndex;
                      if (k !== undefined && flat[k]) {
                        fromChart.current = true;
                        setOpen(flat[k]!);
                      }
                    },
                  }}
                />
              </div>
            )}
            {al.failedCount > 0 && (
              <p className="alarms-count inc-note" role="status">
                {al.failedCount} of {al.total} alarms could not be loaded.
              </p>
            )}
            {al.truncated && (
              <p className="alarms-count inc-note">
                Showing the first 100 alarms of {i.alarmCount}.
              </p>
            )}
            <table className="alarms-tbl inc-tbl">
              <caption className="sr-only">
                Alarms of this incident{grouped ? ', grouped by source' : ''}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Pri</th>
                  <th scope="col">Meter</th>
                  <th scope="col">Kind</th>
                  <th scope="col">Message</th>
                  <th scope="col">Started (Pakistan Time)</th>
                  <th scope="col">Duration</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, n) => (
                  <Fragment key={r.key}>
                    {grouped && (n === 0 || rows[n - 1]!.group !== r.group) && (
                      <tr className="alarms-grp">
                        <th scope="rowgroup" colSpan={6}>
                          {r.group}
                        </th>
                      </tr>
                    )}
                    {r.alarms.map((a) => (
                      <tr key={a.id}>
                        <td>
                          <span className={`alarms-pri ${PRIORITY_LETTER[a.priority]}`}>
                            {PRIORITY_LETTER[a.priority]}
                          </span>
                        </td>
                        <td className="alarms-nw">{r.label}</td>
                        <td className="alarms-nw">{kindLabel(a)}</td>
                        <td className="alarms-msg">
                          <button
                            type="button"
                            className="alarms-msgbtn"
                            aria-haspopup="dialog"
                            onClick={() => {
                              fromChart.current = false;
                              setOpen(a);
                            }}
                          >
                            {alarmMessage(a)}
                          </button>
                        </td>
                        <td className="alarms-nw">{fmtIsoDateTime(a.startedAt)}</td>
                        <td className="alarms-nw">{fmtDuration(a, now)}</td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
      {open && (
        <AlarmDrawer
          alarm={open}
          now={now}
          canAck={false}
          onAck={() => undefined}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
