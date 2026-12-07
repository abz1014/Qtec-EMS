import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { IncidentDto } from '@qtech-ems/contracts';
import { useNow } from '../../useNow';
import { PRIORITY_LABEL, PRIORITY_LETTER } from '../model';
import { useIncidentPages } from './api';
import { incidentDuration, meterCount, relStart } from './model';

/** One incident as a card: priority badge, title, meters, relative start, duration. The whole card is the link. */
export function IncidentCard({ incident: i, now }: { incident: IncidentDto; now: number }) {
  const multi = i.deviceCount >= 2;
  return (
    <li className={`inc-card${multi ? ' multi' : ''}`}>
      <Link
        to={`/alarms/incidents/${encodeURIComponent(i.id)}`}
        className="inc-link"
      >
        <span className={`alarms-pri ${PRIORITY_LETTER[i.maxPriority]}`} aria-hidden="true">
          {PRIORITY_LETTER[i.maxPriority]}
        </span>
        <span className="inc-main">
          <span className="inc-title">{i.title}</span>
          <span className="inc-meta">
            <span>{meterCount(i.deviceCount)}</span>
            <span>
              {i.alarmCount} alarm{i.alarmCount === 1 ? '' : 's'}
            </span>
            <span>Started {relStart(i.startedAt, now)}</span>
            <span>Duration {incidentDuration(i, now)}</span>
            <span>{PRIORITY_LABEL[i.maxPriority]} priority</span>
          </span>
        </span>
        {multi && <span className="inc-flag">Multi-device</span>}
      </Link>
    </li>
  );
}

/** The list page: newest first, 10 per page (previous / next over the keyset pages). */
export function IncidentList() {
  const now = useNow(30_000);
  const q = useIncidentPages();
  const [idx, setIdx] = useState(0);
  const pages = q.data?.pages ?? [];
  const page = pages[Math.min(idx, Math.max(pages.length - 1, 0))];
  const items = useMemo(() => page?.items ?? [], [page]);
  const hasNext = idx < pages.length - 1 || Boolean(page?.nextCursor);

  const next = async () => {
    if (idx + 1 < pages.length) setIdx(idx + 1);
    else if (page?.nextCursor) {
      const r = await q.fetchNextPage();
      if (r.data && r.data.pages.length > idx + 1) setIdx(idx + 1);
    }
  };

  return (
    <div className="alarms-wrap inc-wrap">
      <div className="alarms-bar">
        <span className="alarms-count" aria-live="polite">
          {q.isPending
            ? 'Loading incidents...'
            : `Page ${idx + 1}: ${items.length} incident${items.length === 1 ? '' : 's'}`}
        </span>
        <span className="alarms-grow" />
        <button
          type="button"
          className="alarms-btn"
          disabled={idx === 0}
          onClick={() => setIdx(idx - 1)}
        >
          Previous
        </button>
        <button
          type="button"
          className="alarms-btn"
          disabled={!hasNext || q.isFetchingNextPage}
          onClick={() => void next()}
        >
          {q.isFetchingNextPage ? 'Loading...' : 'Next'}
        </button>
      </div>
      <div className="alarms-scroll">
        {q.isPending ? (
          <div className="alarms-empty" aria-busy="true">
            Loading incidents...
          </div>
        ) : q.isError ? (
          <div className="alarms-empty" role="alert">
            Could not load incidents.{' '}
            <button type="button" className="alarms-mini" onClick={() => void q.refetch()}>
              Retry
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="alarms-empty">No incidents.</div>
        ) : (
          <ul className="inc-list" aria-label="Incidents, newest first">
            {items.map((i) => (
              <IncidentCard key={i.id} incident={i} now={now} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
