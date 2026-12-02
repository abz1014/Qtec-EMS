import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Loader } from 'lucide-react';
import { useDevices, useEvents } from '@/shared/api/queries';
import type { EventItem } from '@/shared/api/types';
import { fmtAgo } from '@/shared/lib/time';
import { Card } from '@/shared/ui';
import {
  KIND_META,
  SEVERITY_STYLE,
  dayHeading,
  detailSummary,
  fmtEventExact,
  fmtEventTime,
  flattenPages,
  groupByDay,
  kindMeta,
  kindOptions,
  prettyDetail,
} from './model';

const REFRESH_MS = 15_000;

const selectCls =
  'rounded-lg border border-line/50 bg-surface px-2.5 py-1.5 text-sm text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-live';

function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

function EventRow({ e, meterName, now }: { e: EventItem; meterName: string; now: number }) {
  const [open, setOpen] = useState(false);
  const meta = kindMeta(e.kind);
  const sev = SEVERITY_STYLE[meta.severity];
  const Icon = meta.icon;
  const summary = detailSummary(e.detail);
  const panelId = `ev-${e.id}`;
  return (
    <li className="relative pl-12">
      <span
        aria-hidden="true"
        className={`absolute left-0 top-3 grid h-8 w-8 place-items-center rounded-full border ${sev.ring} ${sev.bg} ${sev.text}`}
      >
        <Icon size={16} />
      </span>
      <div className="rounded-xl transition-colors hover:bg-raised/40">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((o) => !o)}
          className="flex w-full items-start gap-3 rounded-xl px-3 py-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-live"
        >
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="font-medium text-ink">{meta.label}</span>
              <span
                className={`rounded-full border px-1.5 text-[11px] leading-4 ${sev.ring} ${sev.bg} ${sev.text}`}
              >
                {sev.word}
              </span>
              <span className="text-sm text-dim">{meterName}</span>
            </span>
            {summary && <span className="mt-0.5 block truncate text-xs text-faint">{summary}</span>}
          </span>
          <span className="shrink-0 text-right">
            <time dateTime={e.time} className="num block text-sm text-ink">
              {fmtEventTime(e.time)}
            </time>
            <span className="block text-xs text-faint">{fmtAgo(e.time, now)}</span>
          </span>
          <ChevronDown
            size={16}
            aria-hidden="true"
            className={`mt-1 shrink-0 text-faint transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </button>
        {open && (
          <div id={panelId} className="px-3 pb-3">
            <p className="text-xs text-dim">{meta.hint}</p>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
              <dt className="text-faint">Time</dt>
              <dd className="text-dim">{fmtEventExact(e.time)}</dd>
              <dt className="text-faint">Kind</dt>
              <dd className="text-dim">{e.kind}</dd>
              <dt className="text-faint">Event ID</dt>
              <dd className="break-all text-dim">{e.id}</dd>
            </dl>
            <pre
              tabIndex={0}
              aria-label="Event detail"
              className="mt-2 max-h-72 overflow-auto rounded-lg border border-line/40 bg-bg/60 p-3 text-xs leading-relaxed text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-live"
            >
              {prettyDetail(e.detail)}
            </pre>
          </div>
        )}
      </div>
    </li>
  );
}

export function EventsPage() {
  const devices = useDevices();
  const [deviceId, setDeviceId] = useState('');
  const [kind, setKind] = useState('');
  const [auto, setAuto] = useState(true);
  const now = useNow(30_000);

  const q = useEvents(
    { deviceId: deviceId || undefined, kind: kind || undefined },
    { refetchMs: auto ? REFRESH_MS : false },
  );
  const items = useMemo(() => flattenPages(q.data?.pages), [q.data]);
  const groups = useMemo(() => groupByDay(items), [items]);
  const kinds = useMemo(() => {
    // keep the currently selected kind visible even if it is unknown or filtered to nothing
    const seen = items.map((i) => i.kind);
    if (kind) seen.push(kind);
    return kindOptions(seen);
  }, [items, kind]);
  const names = useMemo(
    () => new Map((devices.data ?? []).map((d) => [d.id, d.name])),
    [devices.data],
  );
  const nameOf = (id: string | null) => (id === null ? 'Whole site' : (names.get(id) ?? id));
  const filtered = !!deviceId || !!kind;

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight">Events</h1>
          <p className="mt-1 text-sm text-dim">
            Communication, service and configuration events, newest first. Times are Asia/Karachi.
          </p>
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-dim">
          <input
            type="checkbox"
            checked={auto}
            onChange={(e) => setAuto(e.target.checked)}
            className="h-4 w-4 accent-[rgb(var(--live))]"
          />
          Refresh every 15 s
        </label>
      </header>

      <Card className="flex flex-wrap items-center gap-x-5 gap-y-3 p-4" aria-label="Filters">
        <label className="flex items-center gap-2 text-sm text-dim">
          Meter
          <select
            value={deviceId}
            onChange={(e) => setDeviceId(e.target.value)}
            className={selectCls}
          >
            <option value="">All meters</option>
            {(devices.data ?? []).map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm text-dim">
          Kind
          <select value={kind} onChange={(e) => setKind(e.target.value)} className={selectCls}>
            <option value="">All kinds</option>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {KIND_META[k]?.label ?? kindMeta(k).label}
              </option>
            ))}
          </select>
        </label>
        {filtered && (
          <button
            type="button"
            onClick={() => {
              setDeviceId('');
              setKind('');
            }}
            className="text-sm text-live underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-live"
          >
            Clear filters
          </button>
        )}
        <span className="ml-auto text-xs text-faint" aria-live="polite">
          {q.isFetching && !q.isPending
            ? 'Updating…'
            : items.length
              ? `${items.length} loaded`
              : ''}
        </span>
      </Card>

      {q.isPending ? (
        <p role="status" className="p-8 text-dim">
          Loading events…
        </p>
      ) : q.isError && items.length === 0 ? (
        <Card className="p-6" role="alert">
          <h2 className="font-display text-lg font-semibold">Can't load events</h2>
          <p className="mt-1 text-sm text-dim">
            {q.error.message}.{' '}
            <button type="button" className="text-live underline" onClick={() => void q.refetch()}>
              Try again
            </button>
          </p>
        </Card>
      ) : items.length === 0 ? (
        <Card className="p-10 text-center">
          <h2 className="font-display text-lg font-semibold">
            {filtered ? 'No events match these filters' : 'No events recorded yet'}
          </h2>
          <p className="mt-1 text-sm text-dim">
            {filtered
              ? 'Try another meter or kind, or clear the filters.'
              : 'Events appear here when a meter drops off, comes back, or the service changes state.'}
          </p>
        </Card>
      ) : (
        <Card className="p-4 sm:p-5">
          {q.isError && (
            <p role="alert" className="mb-3 rounded-lg bg-bad/10 px-3 py-2 text-sm text-bad">
              Refresh failed: {q.error.message}. Showing what was already loaded.
            </p>
          )}
          {groups.map((g) => (
            <section key={g.day} aria-label={dayHeading(g.day, now)} className="mb-5 last:mb-0">
              <h2 className="sticky top-0 z-10 -mx-1 mb-2 bg-surface/80 px-1 py-1 text-sm font-medium text-dim backdrop-blur">
                {dayHeading(g.day, now)}
              </h2>
              <ol className="relative space-y-0.5 before:absolute before:bottom-4 before:left-4 before:top-4 before:w-px before:bg-line/40 before:content-['']">
                {g.items.map((e) => (
                  <EventRow key={e.id} e={e} meterName={nameOf(e.deviceId)} now={now} />
                ))}
              </ol>
            </section>
          ))}
          <div className="mt-2 flex justify-center">
            {q.hasNextPage ? (
              <button
                type="button"
                onClick={() => void q.fetchNextPage()}
                disabled={q.isFetchingNextPage}
                className="inline-flex items-center gap-2 rounded-xl border border-line/50 bg-surface/60 px-4 py-2 text-sm font-medium transition-colors hover:border-live/60 hover:text-live focus-visible:outline focus-visible:outline-2 focus-visible:outline-live disabled:opacity-60"
              >
                {q.isFetchingNextPage && (
                  <Loader size={14} className="animate-spin" aria-hidden="true" />
                )}
                {q.isFetchingNextPage ? 'Loading…' : 'Load older events'}
              </button>
            ) : (
              <p className="text-xs text-faint">That's every event for this selection.</p>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
