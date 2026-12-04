import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useActiveSite } from '@/shared/site';
import { useHeaderAlarmCounts } from './headerCounts';
import { startAlarmSound, soundStore, useAlarmSound } from './AlarmSound';
import { HEADER_PRIORITIES, countsSentence, priorityHref } from './priorities';
import { useThrottledText } from './useThrottledText';
import { MobileStatusChip } from './MobileStatusChip';
import './annunciator.css';

/**
 * The v2 header alarm counters: High, Medium and Low active alarms (AD-B3), each linking to Active alarms
 * filtered to that priority. A status region announces changes at most every 5 s. With sound enabled
 * (user menu), a speaker button mutes and unmutes the beep that plays for a new High alarm.
 */
export function AlarmAnnunciator() {
  const { siteId } = useActiveSite();
  const counts = useHeaderAlarmCounts(siteId);
  const spoken = useThrottledText(countsSentence(counts));
  const soundOn = useAlarmSound((s) => s.enabled);

  useEffect(() => startAlarmSound(), []);

  return (
    <>
      <div className="tb-alarms" role="group" aria-label="Active alarms by priority">
        {HEADER_PRIORITIES.map(([key, letter, name]) => (
          <Link
            key={key}
            to={priorityHref(key)}
            className={`chip p-${letter}`}
            title={`${name} priority active alarms`}
            aria-label={`${counts?.[key] ?? 0} ${name.toLowerCase()} priority active alarms`}
            data-priority={key}
          >
            {counts?.[key] ?? 0}
          </Link>
        ))}
      </div>
      <span className="sr-only" role="status" data-testid="alarm-announce">
        {spoken}
      </span>
      <MobileStatusChip counts={counts} />
      {soundOn && <MuteButton />}
    </>
  );
}

function MuteButton() {
  const muted = useAlarmSound((s) => s.muted);
  return (
    <button
      type="button"
      className="tb-mute"
      aria-pressed={muted}
      aria-label="Mute alarm sound"
      title={muted ? 'Alarm sound is muted' : 'Mute alarm sound'}
      onClick={() => soundStore.getState().setMuted(!muted)}
    >
      <svg
        viewBox="0 0 24 24"
        width="16"
        height="16"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M11 5 6 9H3v6h3l5 4z" />
        {muted ? (
          <path d="m16 9 5 6m0-6-5 6" />
        ) : (
          <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
        )}
      </svg>
    </button>
  );
}
