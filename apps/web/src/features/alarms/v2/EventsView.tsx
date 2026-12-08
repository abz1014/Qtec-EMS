import { useEffect, useMemo, useState } from 'react';
import { useSystemEvents } from './hooks';
import { eventsCsv, eventsFromCommAlarms, eventsFromFeed, mergeEvents } from './events';
import { fmtDateTime } from './model';
import { downloadCsv, toCsv } from '@/features/dashboards/gadgets/csv';

export interface RowsSink {
  (headers: string[], rows: string[][]): void;
}

/** System Events page: timeline of service, configuration and communication events with category and text filters. */
export function EventsView({ onRows }: { onRows: RowsSink }) {
  const { events, comm } = useSystemEvents();
  const [cat, setCat] = useState('');
  const [q, setQ] = useState('');

  const all = useMemo(
    () =>
      mergeEvents(
        eventsFromFeed(events.data?.items ?? []),
        eventsFromCommAlarms(comm.data?.items ?? [], events.data?.items ?? []),
      ),
    [events.data, comm.data],
  );
  const cats = useMemo(() => [...new Set(all.map((e) => e.cat))].sort(), [all]);
  const cur = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return all.filter(
      (e) =>
        (!cat || e.cat === cat) && (!needle || `${e.text} ${e.cat}`.toLowerCase().includes(needle)),
    );
  }, [all, cat, q]);

  useEffect(() => {
    onRows(['Time (Pakistan Time)', 'Category', 'Event'], eventsCsv(cur));
  }, [cur, onRows]);

  const exportCsv = () =>
    downloadCsv(
      'system-events.csv',
      toCsv({ header: ['Time (Pakistan Time)', 'Category', 'Event'], rows: eventsCsv(cur) }),
    );
  const loading = events.isPending || comm.isPending;

  return (
    <div className="alarms-wrap">
      <div className="alarms-bar">
        <select
          className="alarms-sel"
          aria-label="Event category"
          value={cat}
          onChange={(e) => setCat(e.target.value)}
        >
          <option value="">All categories</option>
          {cats.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <input
          className="alarms-search"
          type="search"
          placeholder="Search events..."
          aria-label="Search events"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <span className="alarms-count" aria-live="polite">
          {cur.length} events
        </span>
        <span className="alarms-grow" />
        <button type="button" className="alarms-btn" onClick={exportCsv}>
          Export CSV
        </button>
      </div>
      <div className="alarms-scroll" tabIndex={0} role="region" aria-label="System events">
        {loading ? (
          <div className="alarms-empty" aria-busy="true">
            Loading events...
          </div>
        ) : events.isError && comm.isError ? (
          <div className="alarms-empty" role="alert">
            Could not load events.
          </div>
        ) : cur.length === 0 ? (
          <div className="alarms-empty">No events match.</div>
        ) : (
          <ul className="alarms-tl">
            {cur.map((e, i) => (
              <li key={`${e.t}-${i}`}>
                <span className={`alarms-dot ${e.dot}`} aria-hidden="true" />
                <span className="alarms-tm">{fmtDateTime(e.t)}</span>
                <span className="alarms-cat">{e.cat}</span>
                <span className="alarms-tx">{e.text}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
