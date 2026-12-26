import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { AlarmDto } from '@qtech-ems/contracts';
import { useAuth } from '@/app/auth';
import { Button, Pill, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import { useAckAlarm } from '@/shared/api/queries';
import { fmtSiteDateTime } from '@/shared/lib/time';
import { PRIORITY_META, describeAlarm, fmtDuration, fmtValue, trendTag } from './model';
import './alarms.css';
import { meterReplaced, RAISED_TEXT, raisedToAlarm, REPLACED_TEXT } from './v2/model';

/** One alarm: priority bar, plain-language cause and action, readings, acknowledge and links. */
export function AlarmRow({
  alarm,
  deviceName,
  now,
}: {
  alarm: AlarmDto;
  deviceName: string;
  now: number;
}) {
  const p = PRIORITY_META[alarm.priority];
  const text = describeAlarm(alarm);
  const { can } = useAuth();
  const ack = useAckAlarm();
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const active = alarm.state === 'active';
  const device = alarm.deviceId;
  const deviceUrl = device ? `/diagrams/devices/${encodeURIComponent(device)}` : null;
  const trendUrl = device
    ? `${deviceUrl}?trend=${trendTag(alarm.kind)}&at=${encodeURIComponent(alarm.startedAt)}`
    : null;
  const canAck = can('alarms.ack');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    ack.mutate(
      { id: alarm.id, note: note.trim() || undefined },
      { onSuccess: () => setAsking(false) },
    );
  };

  return (
    <li
      className="q-alarm"
      data-priority={alarm.priority}
      data-state={alarm.state}
      style={{ ['--bar' as string]: p.color }}
    >
      <div className="q-alarm-main">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Pill tone={p.tone} shape>
            {p.label}
          </Pill>
          <span className="font-semibold text-ink">{text.title}</span>
          <span className="text-sm text-muted">
            {deviceUrl ? (
              <Link to={deviceUrl} className="underline-offset-2 hover:underline">
                {deviceName}
              </Link>
            ) : (
              'Whole site'
            )}
          </span>
          <Pill tone={active ? 'bad' : 'ok'}>{active ? 'Active' : 'Cleared'}</Pill>
        </div>
        <p className="mt-1 text-sm text-ink">{text.cause}</p>
        {raisedToAlarm(alarm) && <p className="mt-0.5 text-sm text-ink">{RAISED_TEXT}</p>}
        {meterReplaced(alarm) && <p className="mt-0.5 text-sm text-ink">{REPLACED_TEXT}</p>}
        <p className="mt-0.5 text-sm text-muted">What to do: {text.action}</p>
        <dl className="q-alarm-facts">
          {alarm.peakValue !== null && (
            <div>
              <dt>Peak</dt>
              <dd className="q-val">{fmtValue(alarm.peakValue, alarm.unit)}</dd>
            </div>
          )}
          {alarm.threshold !== null && (
            <div>
              <dt>Limit</dt>
              <dd className="q-val">{fmtValue(alarm.threshold, alarm.unit)}</dd>
            </div>
          )}
          {active && alarm.lastValue !== null && (
            <div>
              <dt>Now</dt>
              <dd className="q-val">{fmtValue(alarm.lastValue, alarm.unit)}</dd>
            </div>
          )}
          <div>
            <dt>Started</dt>
            <dd className="q-val">
              <time dateTime={alarm.startedAt}>{fmtSiteDateTime(Date.parse(alarm.startedAt))}</time>
            </dd>
          </div>
          {alarm.clearedAt && (
            <div>
              <dt>Cleared</dt>
              <dd className="q-val">
                <time dateTime={alarm.clearedAt}>
                  {fmtSiteDateTime(Date.parse(alarm.clearedAt))}
                </time>
              </dd>
            </div>
          )}
          <div>
            <dt>{active ? 'Active for' : 'Lasted'}</dt>
            <dd className="q-val">
              {fmtDuration(alarm.startedAt, alarm.clearedAt ? Date.parse(alarm.clearedAt) : now)}
            </dd>
          </div>
        </dl>
        {alarm.acknowledgedAt && (
          <p className="mt-1.5 text-xs text-muted">
            Acknowledged by <b className="text-ink">{alarm.acknowledgedBy}</b> at{' '}
            {fmtSiteDateTime(Date.parse(alarm.acknowledgedAt))}
            {alarm.ackNote ? ` — “${alarm.ackNote}”` : ''}
          </p>
        )}
        {asking && (
          <form onSubmit={submit} className="mt-2 flex flex-wrap items-center gap-2">
            <TextInput
              aria-label={`Note for ${text.title} on ${deviceName} (optional)`}
              placeholder="Note (optional)"
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="min-w-[14rem] flex-1"
            />
            <Button type="submit" size="sm" variant="primary" disabled={ack.isPending}>
              {ack.isPending ? 'Saving...' : 'Confirm'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            {ack.isError && (
              <span role="alert" className="text-sm text-bad-text">
                {errorText(ack.error)}
              </span>
            )}
          </form>
        )}
      </div>
      <div className="q-alarm-actions">
        {!alarm.acknowledgedAt && !asking && (
          <Button
            size="sm"
            onClick={() => setAsking(true)}
            disabledReason={canAck ? undefined : 'Operators can acknowledge alarms'}
            aria-label={`Acknowledge ${text.title} on ${deviceName}`}
          >
            Acknowledge
          </Button>
        )}
        {deviceUrl && (
          <Link to={deviceUrl} className="q-btn sm ghost">
            Open meter
          </Link>
        )}
        {trendUrl && (
          <Link to={trendUrl} className="q-btn sm ghost">
            View trend
          </Link>
        )}
      </div>
    </li>
  );
}
