import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { Menu, type MenuItem } from '@/design';
import type { AlarmV2Dto } from './contract';
import { LiveDuration } from './LiveDuration';
import {
  RAISED_SHORT,
  raisedToAlarm,
  meterReplaced,
  REPLACED_SHORT,
  NO_ACK_REASON,
  NO_ACK_REASON_ID,
  NO_SHELVE_REASON,
  PRIORITY_LABEL,
  PRIORITY_LETTER,
  alarmMessage,
  areaOf,
  canShelveAlarm,
  fmtDateTime,
  fmtIsoDateTime,
  fmtOccurrences,
  fmtShelfLeft,
  fmtValueVsLimit,
  groupByPriority,
  isAcked,
  isShelved,
  kindLabel,
  trendWindowHref,
} from './model';

export interface AlarmTableProps {
  items: readonly AlarmV2Dto[];
  now: number;
  grouped?: boolean;
  canAck: boolean;
  /** `alarms.shelve`: without it the Shelve item of the row menu stays, disabled, with the reason. */
  canShelve: boolean;
  onAck: (a: AlarmV2Dto) => void;
  onShelve: (a: AlarmV2Dto) => void;
  onUnshelve: (a: AlarmV2Dto) => void;
  onOpen: (a: AlarmV2Dto) => void;
  onTrend: (href: string) => void;
}

const HEAD = [
  'Pri',
  'State',
  'Ack',
  'Time (Pakistan Time)',
  'Meter',
  'Area',
  'Kind',
  'Message',
  'Value vs limit',
  'Duration',
];

function Row({
  a,
  now,
  canAck,
  canShelve,
  onAck,
  onShelve,
  onUnshelve,
  onOpen,
  onTrend,
}: Omit<AlarmTableProps, 'items' | 'grouped'> & { a: AlarmV2Dto }) {
  const active = a.state === 'active';
  const acked = isAcked(a);
  const href = trendWindowHref(a, 'row', now);
  const startMs = Date.parse(a.startedAt);
  const shelved = isShelved(a, now);
  const menu: MenuItem[] = shelved
    ? [
        {
          id: 'unshelve',
          label: 'Unshelve',
          onSelect: () => onUnshelve(a),
          disabledReason: canShelve ? undefined : NO_SHELVE_REASON,
        },
      ]
    : [
        {
          id: 'shelve',
          label: 'Shelve...',
          onSelect: () => onShelve(a),
          disabledReason: !canShelve
            ? NO_SHELVE_REASON
            : canShelveAlarm(a)
              ? undefined
              : 'Cleared and acknowledged: nothing to shelve',
        },
      ];
  return (
    <tr data-id={a.id}>
      <td>
        <span
          className={`alarms-pri ${PRIORITY_LETTER[a.priority]}`}
          title={PRIORITY_LABEL[a.priority]}
        >
          {PRIORITY_LETTER[a.priority]}
        </span>
      </td>
      <td>
        <span className={`alarms-st ${active ? 'active' : 'cleared'}`}>
          {active ? 'Active' : 'Cleared'}
        </span>
        {raisedToAlarm(a) && <span className="alarms-shelf">{RAISED_SHORT}</span>}
        {meterReplaced(a) && <span className="alarms-shelf">{REPLACED_SHORT}</span>}
        {shelved && a.shelvedUntil && (
          <span
            className="alarms-shelf"
            title={`Shelved until ${fmtIsoDateTime(a.shelvedUntil)}${a.shelvedBy ? ` by ${a.shelvedBy}` : ''}${a.shelveNote ? `: ${a.shelveNote}` : ''}`}
          >
            Shelved, {fmtShelfLeft(a.shelvedUntil, now)}
          </span>
        )}
      </td>
      <td>
        {acked ? (
          <span
            className="alarms-ack"
            title={`Acknowledged by ${a.acknowledgedBy ?? 'operator'} at ${fmtIsoDateTime(a.acknowledgedAt)}`}
          >
            &#10003;
            <span className="sr-only">Acknowledged</span>
          </span>
        ) : (
          <span className="alarms-noack" title="Not acknowledged">
            &ndash;<span className="sr-only">Not acknowledged</span>
          </span>
        )}
      </td>
      {/* Time is the first pick-up (startedAt), as the mockup's single time; a re-armed alarm shows its
          count and last pick-up beside it (lastPickupAt), so neither is lost and the sort key stays stable. */}
      <td className="alarms-nw">
        {fmtDateTime(startMs)}
        {a.occurrences > 1 && (
          <span
            className="alarms-occ"
            title={`${fmtOccurrences(a.occurrences)} of this rule on this meter, last pick-up ${fmtIsoDateTime(a.lastPickupAt)}`}
          >
            ×{a.occurrences}
          </span>
        )}
      </td>
      <td className="alarms-nw">
        {a.deviceId ? (
          <Link to={`/diagrams/device/${encodeURIComponent(a.deviceId)}`}>
            {a.deviceName ?? a.deviceId}
          </Link>
        ) : (
          (a.deviceName ?? 'System')
        )}
      </td>
      <td className="alarms-nw">{areaOf(a)}</td>
      <td className="alarms-nw">{kindLabel(a)}</td>
      <td className="alarms-msg">
        <button
          type="button"
          className="alarms-msgbtn"
          onClick={() => onOpen(a)}
          aria-haspopup="dialog"
        >
          {alarmMessage(a)}
        </button>
        <Menu
          icon="⋯"
          alignEnd
          label={`More actions for ${alarmMessage(a)}, ${a.deviceName ?? 'system'}`}
          items={menu}
        />
      </td>
      <td className="alarms-nw">{fmtValueVsLimit(a)}</td>
      <td className="alarms-nw">
        <LiveDuration alarm={a} now={now} />
      </td>
      <td className="alarms-act">
        {!acked && (
          <button
            type="button"
            className="alarms-mini pri"
            aria-disabled={!canAck || undefined}
            aria-describedby={canAck ? undefined : NO_ACK_REASON_ID}
            title={canAck ? undefined : NO_ACK_REASON}
            onClick={() => canAck && onAck(a)}
            aria-label={`Acknowledge ${alarmMessage(a)}, ${a.deviceName ?? 'system'}`}
          >
            Acknowledge
          </button>
        )}
        <button
          type="button"
          className="alarms-mini"
          title={`Window ${fmtDateTime(startMs - 3_600_000)} to ${fmtDateTime(startMs + 3_600_000)}`}
          onClick={() => onTrend(href)}
        >
          Open trend ± 1 h
        </button>
      </td>
    </tr>
  );
}

/** The alarm table of the mockup (columns, classes and texts unchanged); `grouped` adds priority group rows. */
export function AlarmTable({ items, grouped, ...rest }: AlarmTableProps) {
  return (
    <table className="alarms-tbl">
      <thead>
        <tr>
          {HEAD.map((h) => (
            <th key={h} scope="col">
              {h}
            </th>
          ))}
          <th scope="col">
            <span className="sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {grouped
          ? groupByPriority(items).map((g) => (
              <Fragment key={g.priority}>
                <tr className="alarms-grp">
                  <td colSpan={11}>
                    {PRIORITY_LABEL[g.priority]} priority - {g.items.length}
                  </td>
                </tr>
                {g.items.map((a) => (
                  <Row key={a.id} a={a} {...rest} />
                ))}
              </Fragment>
            ))
          : items.map((a) => <Row key={a.id} a={a} {...rest} />)}
      </tbody>
    </table>
  );
}
