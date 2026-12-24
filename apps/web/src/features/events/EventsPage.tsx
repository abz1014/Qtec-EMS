import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, Loader } from 'lucide-react';
import { Button, EmptyState, Panel, Pill, Skeleton } from '@/design';
import { useDevices, useEvents } from '@/shared/api/queries';
import type { EventItem } from '@/shared/api/types';
import { fmtAgo } from '@/shared/lib/time';
import { powerTrendHref } from '@/features/trends/link';
import {
  PERIODS,
  SEVERITY_STYLE,
  dayHeading,
  describeEvent,
  fmtClock,
  fmtEventExact,
  fmtEventTime,
  flattenPages,
  groupByDay,
  groupRuns,
  kindMeta,
  kindOptions,
  periodCutoff,
  type EventRun,
  type PeriodKey,
} from './model';

const REFRESH_MS = 15_000;

function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

function Chip({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
        on
          ? 'border-[var(--line-solid)] bg-head text-ink'
          : 'border-[var(--hairline)] bg-transparent text-muted hover:text-ink'
      }`}
    >
      {children}
    </button>
  );
}

function ChipGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-xs font-semibold text-muted">{label}</span>
      {children}
    </div>
  );
}

function SeverityPill({ kind }: { kind: string }) {
  const sev = SEVERITY_STYLE[kindMeta(kind).severity];
  return (
    <Pill tone={sev.tone} shape>
      {sev.word}
    </Pill>
  );
}

function Why({ e }: { e: EventItem }) {
  const meta = kindMeta(e.kind);
  const { cause, action } = describeEvent(e.kind, e.detail);
  return (
    <>
      <p className="text-xs text-muted">{meta.hint}</p>
      {cause && <p className="mt-1 text-xs text-ink">Cause: {cause}</p>}
      {action && <p className="mt-0.5 text-xs text-ink">What to do: {action}</p>}
    </>
  );
}

/** One line under the title: cause and action in plain words, e.g. "Link timeouts — check the gateway cable". */
function oneLine(e: EventItem): string {
  const { cause, action } = describeEvent(e.kind, e.detail);
  if (cause && action) return `${cause} — ${action.charAt(0).toLowerCase()}${action.slice(1)}`;
  return cause ?? action ?? '';
}

function Row({ run, meterName, now }: { run: EventRun; meterName: string; now: number }) {
  const [open, setOpen] = useState(false);
  const first = run.items[run.items.length - 1]!; // oldest
  const last = run.items[0]!; // newest
  const n = run.items.length;
  const meta = kindMeta(run.kind);
  const summary = oneLine(last);
  const panelId = `ev-${run.key}`;
  return (
    <li className="border-t border-[var(--hairline-soft)] first:border-t-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-start gap-3 rounded-lg px-2 py-3 text-left hover:bg-head"
      >
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium text-ink">
              {meta.label}
              {n > 1 && <span className="q-val"> ×{n}</span>}
            </span>
            <SeverityPill kind={run.kind} />
            <span className="text-sm text-muted">{meterName}</span>
          </span>
          {summary && <span className="mt-0.5 block text-xs text-muted">{summary}</span>}
        </span>
        <span className="shrink-0 text-right">
          {n > 1 ? (
            <span className="q-val block text-sm text-ink">
              {fmtClock(first.time)}–{fmtClock(last.time)}
            </span>
          ) : (
            <time dateTime={last.time} className="q-val block text-sm text-ink">
              {fmtEventTime(last.time)}
            </time>
          )}
          <span className="block text-xs text-muted">{fmtAgo(last.time, now)}</span>
        </span>
        <ChevronDown
          size={16}
          aria-hidden="true"
          className={`mt-1 shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open && (
        <div id={panelId} className="px-2 pb-3">
          <Why e={last} />
          {n > 1 ? (
            <ul aria-label="Occurrences" className="mt-2 space-y-0.5 text-xs text-muted">
              {run.items.map((e) => (
                <li key={e.id} className="q-val">
                  {fmtEventExact(e.time)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="q-val mt-2 text-xs text-muted">{fmtEventExact(last.time)}</p>
          )}
          {last.deviceId && (
            <p className="mt-2 text-xs">
              <Link
                to={powerTrendHref({ deviceIds: [last.deviceId], quantity: 'kw', at: last.time })}
                className="font-medium text-ink underline underline-offset-2 hover:no-underline"
              >
                View trend, 1 h either side
              </Link>
            </p>
          )}
        </div>
      )}
    </li>
  );
}

export function EventsPage() {
  const devices = useDevices();
  const [deviceId, setDeviceId] = useState('');
  const [kind, setKind] = useState('');
  const [period, setPeriod] = useState<PeriodKey>('all');
  const [auto, setAuto] = useState(true);
  const now = useNow(10_000);

  const q = useEvents(
    { deviceId: deviceId || undefined, kind: kind || undefined },
    { refetchMs: auto ? REFRESH_MS : false },
  );
  const loaded = useMemo(() => flattenPages(q.data?.pages), [q.data]);
  const cutoff = periodCutoff(period, now);
  const items = useMemo(() => {
    // the collector's per-meter all-clear after its own start is housekeeping, not an event
    const real = loaded.filter(
      (e) => !(e.kind === 'partial_read_restored' && e.detail?.['start'] === true),
    );
    return cutoff === null ? real : real.filter((e) => new Date(e.time).getTime() >= cutoff);
  }, [loaded, cutoff]);
  // Once the oldest loaded event is outside the period there is nothing older to fetch for it.
  const oldest = loaded[loaded.length - 1];
  const reachedCutoff = cutoff !== null && !!oldest && new Date(oldest.time).getTime() < cutoff;
  const days = useMemo(
    () => groupByDay(items).map((g) => ({ day: g.day, runs: groupRuns(g.items) })),
    [items],
  );
  const kinds = useMemo(() => {
    // keep the currently selected kind visible even if it is unknown or filtered to nothing
    const seen = loaded.map((i) => i.kind);
    if (kind) seen.push(kind);
    return kindOptions(seen);
  }, [loaded, kind]);
  const names = useMemo(
    () => new Map((devices.data ?? []).map((d) => [d.id, d.name])),
    [devices.data],
  );
  const nameOf = (id: string | null) => (id === null ? 'Whole site' : (names.get(id) ?? id));
  const filtered = !!deviceId || !!kind || period !== 'all';

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Events</h1>
          <p className="mt-1 text-sm text-muted">
            What happened on the meters and the collector, newest first. Times are Asia/Karachi.
          </p>
        </div>
        <div className="flex items-center gap-4">
          <span role="status" aria-live="polite" className="text-xs text-muted">
            {q.isFetching && !q.isPending
              ? 'Refreshing…'
              : q.dataUpdatedAt
                ? `Updated ${fmtAgo(new Date(q.dataUpdatedAt).toISOString(), now)}`
                : ''}
          </span>
          <label className="flex cursor-pointer items-center gap-2 text-sm text-muted">
            <input
              type="checkbox"
              checked={auto}
              onChange={(e) => setAuto(e.target.checked)}
              className="h-4 w-4 accent-[var(--brand)]"
            />
            Refresh every 15 s
          </label>
        </div>
      </header>

      <Panel aria-label="Filters">
        <div className="space-y-3">
          <ChipGroup label="Meter">
            <Chip on={deviceId === ''} onClick={() => setDeviceId('')}>
              All meters
            </Chip>
            {(devices.data ?? []).map((d) => (
              <Chip key={d.id} on={deviceId === d.id} onClick={() => setDeviceId(d.id)}>
                {d.name}
              </Chip>
            ))}
          </ChipGroup>
          <ChipGroup label="Type">
            <Chip on={kind === ''} onClick={() => setKind('')}>
              All types
            </Chip>
            {kinds.map((k) => (
              <Chip key={k} on={kind === k} onClick={() => setKind(k)}>
                {kindMeta(k).label}
              </Chip>
            ))}
          </ChipGroup>
          <ChipGroup label="Period">
            {PERIODS.map((p) => (
              <Chip key={p.key} on={period === p.key} onClick={() => setPeriod(p.key)}>
                {p.label}
              </Chip>
            ))}
          </ChipGroup>
          {filtered && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setDeviceId('');
                setKind('');
                setPeriod('all');
              }}
            >
              Clear filters
            </Button>
          )}
        </div>
      </Panel>

      {q.isPending ? (
        <div role="status" aria-label="Loading events">
          <Skeleton height={260} />
        </div>
      ) : q.isError && loaded.length === 0 ? (
        <div role="alert">
          <EmptyState
            title="Can't load events"
            description={`${q.error.message}.`}
            action={<Button onClick={() => void q.refetch()}>Try again</Button>}
          />
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title={filtered ? 'No events match these filters' : 'No events recorded yet'}
          description={
            filtered
              ? 'Try another meter, type or period, or clear the filters.'
              : 'Events appear here when a meter drops off, comes back, or the service changes state.'
          }
        />
      ) : (
        <Panel>
          {q.isError && (
            <p
              role="alert"
              className="mb-3 rounded-lg bg-[var(--bad-bg)] px-3 py-2 text-sm text-[var(--bad-text)]"
            >
              Refresh failed: {q.error.message}. Showing what was already loaded.
            </p>
          )}
          {days.map((g) => (
            <section key={g.day} aria-label={dayHeading(g.day, now)} className="mb-5 last:mb-0">
              <h2 className="mb-1 text-sm font-semibold text-muted">{dayHeading(g.day, now)}</h2>
              <ol>
                {g.runs.map((r) => (
                  <Row key={r.key} run={r} meterName={nameOf(r.deviceId)} now={now} />
                ))}
              </ol>
            </section>
          ))}
          <div className="mt-2 flex justify-center">
            {q.hasNextPage && !reachedCutoff ? (
              <Button onClick={() => void q.fetchNextPage()} disabled={q.isFetchingNextPage}>
                {q.isFetchingNextPage && (
                  <Loader size={14} className="animate-spin" aria-hidden="true" />
                )}
                {q.isFetchingNextPage ? 'Loading…' : 'Load older events'}
              </Button>
            ) : (
              <p className="text-xs text-muted">That's every event for this selection.</p>
            )}
          </div>
        </Panel>
      )}
    </div>
  );
}
