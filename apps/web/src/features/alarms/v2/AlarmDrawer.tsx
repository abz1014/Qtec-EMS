import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { AlarmMiniTrend } from './AlarmMiniTrend';
import { LiveDuration } from './LiveDuration';
import { useAlarmDetail } from './hooks';
import {
  CATEGORY_LABELS,
  NO_ACK_REASON,
  NO_ACK_REASON_ID,
  NO_SHELVE_REASON,
  NO_SHELVE_REASON_ID,
  PRIORITY_LABEL,
  PRIORITY_LETTER,
  alarmMessage,
  areaOf,
  canShelveAlarm,
  fmtIsoDateTime,
  fmtOccurrences,
  fmtShelfLeft,
  fmtValueVsLimit,
  isAcked,
  isShelved,
  kindLabel,
  trendWindowHref,
  RAISED_NOTE,
  RAISED_TEXT,
  raisedToAlarm,
  meterReplaced,
  REPLACED_TEXT,
} from './model';
import { ENERGY_HELD_TEXT } from '@qtech-ems/contracts';
import type { AlarmV2Dto } from './contract';

const TRANSITION_LABEL: Record<string, string> = {
  pickup: 'Picked up',
  dropout: 'Returned to normal',
  ack: 'Acknowledged',
  shelve: 'Shelved',
  unshelve: 'Unshelved',
  extreme: 'New extreme',
  suppress: 'Suppressed',
  unsuppress: 'Unsuppressed',
};

/** `detail.meters` of the data-gap record. */
const gapMeters = (v: unknown): { deviceId: string; name: string; minutes: number | null }[] =>
  Array.isArray(v) ? (v as { deviceId: string; name: string; minutes: number | null }[]) : [];

const incidentHref = (id: string) => `/alarms/incidents/${encodeURIComponent(id)}`;

export interface AlarmDrawerProps {
  /** The row the user opened; shown at once while the detail loads. */
  alarm: AlarmV2Dto;
  now: number;
  canAck: boolean;
  onAck: (a: AlarmV2Dto) => void;
  /** `alarms.shelve`: without it Shelve stays, disabled, with the reason. */
  canShelve?: boolean;
  /** Absent on read-only hosts (the incident page): the drawer then has no shelve controls. */
  onShelve?: (a: AlarmV2Dto) => void;
  onUnshelve?: (a: AlarmV2Dto) => void;
  /** Message of the last failed unshelve. */
  error?: string | null;
  onClose: () => void;
}

/** Detail drawer: the alarm, its transitions, and the links to the trend window and the device. */
export function AlarmDrawer({
  alarm,
  now,
  canAck,
  onAck,
  canShelve = false,
  onShelve,
  onUnshelve,
  error,
  onClose,
}: AlarmDrawerProps) {
  // the data-gap record and its line alarm link to each other: the drawer can move between the two
  const [linked, setLinked] = useState<{ from: string; to: string } | null>(null);
  const detail = useAlarmDetail(linked?.from === alarm.id ? linked.to : alarm.id);
  const { pathname } = useLocation();
  const a = detail.data?.alarm ?? alarm;
  const linkedId = typeof a.detail['linkedAlarmId'] === 'string' ? a.detail['linkedAlarmId'] : null;
  const meters = gapMeters(a.detail['meters']);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => opener?.focus?.();
  }, []);

  // Empty names (a comm_loss alarm carries none) fall through to the kind label; no label hides the row.
  const ruleName = detail.data?.rule?.name || a.ruleName || kindLabel(a) || '';
  const trend = trendWindowHref(a, 'drawer', now);
  const shelved = isShelved(a, now);
  return (
    <div
      ref={ref}
      className="alarms-drawer"
      role="dialog"
      aria-label={`Alarm ${alarmMessage(a)}`}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <header>
        <span className={`alarms-pri ${PRIORITY_LETTER[a.priority]}`}>
          {PRIORITY_LETTER[a.priority]}
        </span>
        <h2>{alarmMessage(a)}</h2>
        <button
          type="button"
          className="alarms-btn"
          onClick={onClose}
          aria-label="Close alarm details"
        >
          Close
        </button>
      </header>
      <div className="alarms-dbody">
        <dl>
          <dt>Priority</dt>
          <dd>{PRIORITY_LABEL[a.priority]}</dd>
          <dt>State</dt>
          <dd>{a.state === 'active' ? 'Active' : 'Cleared'}</dd>
          <dt>Meter</dt>
          <dd>{a.deviceName ?? 'System'}</dd>
          <dt>Location</dt>
          <dd>{a.nodePath ?? areaOf(a)}</dd>
          {ruleName && (
            <>
              <dt>Rule</dt>
              <dd>{ruleName}</dd>
            </>
          )}
          <dt>Category</dt>
          <dd>{CATEGORY_LABELS[a.category] ?? a.category}</dd>
          <dt>Value vs limit</dt>
          <dd>{fmtValueVsLimit(a)}</dd>
          <dt>First pick-up</dt>
          <dd>{fmtIsoDateTime(a.startedAt)}</dd>
          <dt>Last pick-up</dt>
          <dd>
            {fmtIsoDateTime(a.lastPickupAt)} ({fmtOccurrences(a.occurrences)} of this rule on this
            meter)
          </dd>
          <dt>Cleared</dt>
          <dd>{fmtIsoDateTime(a.clearedAt)}</dd>
          {raisedToAlarm(a) && (
            <>
              <dt>Why</dt>
              <dd>{RAISED_TEXT}</dd>
            </>
          )}
          {meterReplaced(a) && (
            <>
              <dt>Why</dt>
              <dd>{REPLACED_TEXT}</dd>
            </>
          )}
          {a.detail['foundOnCatchUp'] === true && (
            <>
              <dt>Found</dt>
              <dd>
                After a restart, from the stored history (times are to the minute). Not seen live.
              </dd>
            </>
          )}
          <dt>Duration</dt>
          <dd>
            <LiveDuration alarm={a} now={now} />
          </dd>
          <dt>Acknowledged</dt>
          <dd>
            {isAcked(a)
              ? `${a.acknowledgedBy ?? 'operator'}, ${fmtIsoDateTime(a.acknowledgedAt)}${a.ackNote ? `: ${a.ackNote}` : ''}`
              : 'Not yet'}
          </dd>
          {shelved && a.shelvedUntil && (
            <>
              <dt>Shelved</dt>
              <dd>
                until {fmtIsoDateTime(a.shelvedUntil)} ({fmtShelfLeft(a.shelvedUntil, now)})
                {a.shelvedBy ? `, by ${a.shelvedBy}` : ''}
                {a.shelveNote ? `: ${a.shelveNote}` : ''}
              </dd>
            </>
          )}
          {meters.length > 0 && (
            <>
              <dt>Meters</dt>
              <dd>
                <p className="alarms-count">
                  The title gives the length of the line outage; the list gives each meter&apos;s
                  own time. The list shows every meter of the line.
                </p>
                <ul aria-label="Data gap per meter">
                  {meters.map((m) => (
                    <li key={m.deviceId}>
                      {m.name}:{' '}
                      {m.minutes !== null
                        ? `${m.minutes} min`
                        : a.state === 'active'
                          ? 'not back yet'
                          : 'not back when this record closed'}
                    </li>
                  ))}
                </ul>
              </dd>
            </>
          )}
          {a.ruleName.startsWith(ENERGY_HELD_TEXT) && (
            <>
              <dt>Review</dt>
              <dd>
                <Link
                  className="alarms-lnk"
                  to={`/setup/held-energy${a.deviceId ? `?device=${encodeURIComponent(a.deviceId)}` : ''}`}
                >
                  Open held readings
                </Link>
              </dd>
            </>
          )}
          {linkedId && (
            <>
              <dt>Linked</dt>
              <dd>
                <button
                  type="button"
                  className="alarms-btn"
                  onClick={() => setLinked({ from: alarm.id, to: linkedId })}
                >
                  {meters.length > 0
                    ? 'Show the line or gateway alarm'
                    : 'Show the data gap record'}
                </button>
              </dd>
            </>
          )}
          {detail.data?.incident && (
            <>
              <dt>Incident</dt>
              <dd>
                {detail.data.incident.title} ({detail.data.incident.alarmCount} alarms){' '}
                {pathname !== incidentHref(detail.data.incident.id) && (
                  <Link className="alarms-lnk" to={incidentHref(detail.data.incident.id)}>
                    Show incident
                  </Link>
                )}
              </dd>
            </>
          )}
        </dl>
        <AlarmMiniTrend alarm={a} now={now} />
        <h3>Transitions</h3>
        {detail.isPending ? (
          <p aria-busy="true">Loading...</p>
        ) : detail.isError ? (
          <p role="alert">Could not load the transitions.</p>
        ) : detail.data.transitions.length === 0 ? (
          <p>No transitions recorded.</p>
        ) : (
          <ol>
            {detail.data.transitions.map((t) => (
              <li key={t.id}>
                <span className="alarms-tt">{fmtIsoDateTime(t.time)}</span>
                <span>
                  {t.kind === 'dropout' && t.note === RAISED_NOTE ? (
                    RAISED_TEXT
                  ) : (
                    <>
                      {TRANSITION_LABEL[t.kind] ?? t.kind}
                      {t.actorName ? ` by ${t.actorName}` : ''}
                      {t.note ? `: ${t.note}` : ''}
                    </>
                  )}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
      <footer>
        {error && (
          <p className="alarms-err" role="alert">
            {error}
          </p>
        )}
        {!isAcked(a) && (
          <button
            type="button"
            className="alarms-btn pri"
            aria-disabled={!canAck || undefined}
            aria-describedby={canAck ? undefined : NO_ACK_REASON_ID}
            title={canAck ? undefined : NO_ACK_REASON}
            onClick={() => canAck && onAck(a)}
          >
            Acknowledge
          </button>
        )}
        {!onShelve ? null : shelved ? (
          <button
            type="button"
            className="alarms-btn"
            aria-disabled={!canShelve || undefined}
            aria-describedby={canShelve ? undefined : NO_SHELVE_REASON_ID}
            title={canShelve ? undefined : NO_SHELVE_REASON}
            onClick={() => canShelve && onUnshelve?.(a)}
          >
            Unshelve
          </button>
        ) : canShelveAlarm(a) ? (
          <button
            type="button"
            className="alarms-btn"
            aria-disabled={!canShelve || undefined}
            aria-describedby={canShelve ? undefined : NO_SHELVE_REASON_ID}
            title={canShelve ? undefined : NO_SHELVE_REASON}
            onClick={() => canShelve && onShelve(a)}
          >
            Shelve
          </button>
        ) : null}
        {onShelve && !canShelve && (
          <span id={NO_SHELVE_REASON_ID} className="alarms-count alarms-shelf-why">
            {NO_SHELVE_REASON}
          </span>
        )}
        <Link className="alarms-lnk" to={trend}>
          Open trend
        </Link>
        {a.deviceId && (
          <Link className="alarms-lnk" to={`/diagrams/device/${encodeURIComponent(a.deviceId)}`}>
            Open device
          </Link>
        )}
      </footer>
    </div>
  );
}
