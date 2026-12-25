import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useAuth } from '@/app/auth';
import { EChart } from '@/design/charts';
import { useNow } from '../../useNow';
import { AckDialog } from '../AckDialog';
import { AlarmDrawer } from '../AlarmDrawer';
import { AlarmMessages } from '../AlarmMessages';
import { alarmsV2Api } from '../api';
import type { AlarmV2Dto } from '../contract';
import {
  NO_ACK_REASON,
  NO_ACK_REASON_ID,
  PRIORITY_LABEL,
  PRIORITY_LETTER,
  ackProblem,
  alarmMessage,
  alarmOnDevice,
  failedText,
  fmtDuration,
  fmtIsoDateTime,
  isAcked,
  kindLabel,
} from '../model';
import { useAckOne } from '../hooks';
import { useIncident, useIncidentAlarms } from './api';
import {
  buildRows,
  buildTimelineOption,
  incidentDuration,
  meterCount,
  relStart,
  timelineHeight,
} from './model';
import { useOneAtATimeByKey } from '@/shared/lib/useOneAtATime';

/** Timeline of one incident: one row per device, one bar per alarm; the table below carries the same data. */
export function IncidentDetail({ id }: { id: string }) {
  const now = useNow(30_000);
  const inc = useIncident(id);
  const al = useIncidentAlarms(id);
  const [grouped, setGrouped] = useState(false);
  const [open, setOpen] = useState<AlarmV2Dto | null>(null);
  const { can } = useAuth();
  const canAck = can('alarms.ack');
  const ackOne = useAckOne();
  const qc = useQueryClient();
  const [ackTarget, setAckTarget] = useState<AlarmV2Dto | null>(null);
  const [ackError, setAckError] = useState<string | null>(null);
  const closeAck = () => {
    setAckTarget(null);
    setAckError(null);
  };
  /** A failure whose window is gone: stays until it is closed. */
  const [failure, setFailure] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);
  /** As on the list pages: an answer that comes late was sent for one alarm only. */
  const showing = useRef<{ ack: string | null; open: string | null }>({ ack: null, open: null });
  useLayoutEffect(() => {
    showing.current = { ack: ackTarget?.id ?? null, open: open?.id ?? null };
  });
  // Same single-alarm acknowledge as the list pages: a conflict re-reads the alarm and retries on its revision.
  const [once, isRunning] = useOneAtATimeByKey();
  const submitAck = async (note: string) => {
    if (ackTarget === null) return;
    setAckError(null);
    const target = ackTarget;
    const here = () => showing.current.ack === target.id;
    const close = () => {
      if (here()) closeAck();
    };
    const fail = (message: string, lost?: string) => {
      if (here()) setAckError(message);
      else setFailure(failedText('acknowledge', alarmOnDevice(target), message, lost));
    };
    const r = await ackOne.mutateAsync({
      id: target.id,
      revision: target.revision,
      ...(note ? { note } : {}),
    });
    // The incident's alarm read is not under ['alarms']: refresh them so the drawer shows the new state.
    void qc.invalidateQueries({ queryKey: ['incidents', 'alarms'] });
    if (r.kind === 'ok') {
      setToast(`Acknowledged ${alarmOnDevice(target)}`);
      if (showing.current.open === target.id) setOpen(null);
      close();
    } else if (r.kind === 'conflict') {
      try {
        const fresh = (await alarmsV2Api.detail(target.id)).alarm;
        if (isAcked(fresh)) {
          setToast(
            `${alarmOnDevice(fresh)} was already acknowledged by ${fresh.acknowledgedBy ?? 'someone else'}`,
          );
          close();
        } else {
          if (here()) setAckTarget(fresh);
          fail(ackProblem([{ id: fresh.id, outcome: 'conflict' }])!);
        }
      } catch {
        fail(ackProblem([{ id: target.id, outcome: 'conflict' }])!);
      }
    } else fail(r.message, r.lost);
  };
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
  const truncated = i !== undefined && i.alarmCount > al.alarms.length && al.alarms.length > 0;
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
        {/* Always mounted so a screen reader hears the text when it appears; empty when there is nothing to say. */}
        <p className="alarms-count inc-note" role="status">
          {[
            al.failed && al.alarms.length > 0 ? 'The alarms could not be refreshed.' : '',
            truncated ? `Showing the newest ${al.alarms.length} alarms of ${i.alarmCount}.` : '',
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
        {al.pending && flat.length === 0 ? (
          <div className="alarms-empty" aria-busy="true">
            Loading alarms...
          </div>
        ) : al.failed && al.alarms.length === 0 ? (
          <div className="alarms-empty" role="alert">
            Could not load the alarms of this incident.
          </div>
        ) : flat.length === 0 ? (
          <div className="alarms-empty">No stored alarms for this incident.</div>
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
          canAck={canAck}
          onAck={(a) => setAckTarget(a)}
          onClose={() => setOpen(null)}
        />
      )}
      {ackTarget !== null && (
        <AckDialog
          count={1}
          label={`${alarmMessage(ackTarget)} (${ackTarget.deviceName ?? 'System'})`}
          busy={isRunning(`ack:${ackTarget.id}`)}
          error={ackError}
          onSubmit={(n) => void once(() => submitAck(n), `ack:${ackTarget.id}`)}
          onClose={closeAck}
        />
      )}
      <AlarmMessages toast={toast} failure={failure} onClose={() => setFailure(null)} />
      {!canAck && (
        <div id={NO_ACK_REASON_ID} className="sr-only">
          {NO_ACK_REASON}
        </div>
      )}
    </div>
  );
}
