import { useMemo } from 'react';
import { RotateCw } from 'lucide-react';
import { Button, EmptyState, Panel, Pill, Skeleton } from '@/design';
import { useEvents } from '@/shared/api/queries';
import { fmtAgo } from '@/shared/lib/time';
import {
  SEVERITY_STYLE,
  describeEvent,
  fmtEventTime,
  flattenPages,
  isHousekeeping,
  kindMeta,
} from '@/features/events/model';

/** Events for this device only: communication failures and recoveries, quality and counter events. */
export function LogsTab({ id }: { id: string }) {
  const q = useEvents({ deviceId: id }, { pageSize: 25, refetchMs: 30_000 });
  const items = useMemo(
    () => flattenPages(q.data?.pages).filter((e) => !isHousekeeping(e)),
    [q.data],
  );

  if (q.isPending) {
    return (
      <div className="mt-3" role="status" aria-label="Loading events">
        <Skeleton height={160} />
      </div>
    );
  }
  if (q.isError && items.length === 0) {
    return (
      <Panel className="mt-3" role="alert">
        <p className="text-sm">Can&apos;t load this meter&apos;s events. {q.error.message}</p>
        <Button className="mt-3" onClick={() => void q.refetch()}>
          <RotateCw className="h-4 w-4" aria-hidden="true" /> Try again
        </Button>
      </Panel>
    );
  }
  if (items.length === 0) {
    return (
      <div className="mt-3">
        <EmptyState
          title="No events for this meter"
          description="Communication and data-quality events appear here when they happen."
        />
      </div>
    );
  }
  return (
    <Panel className="mt-3" title="Device events">
      <ul aria-label="Device events">
        {items.map((e) => {
          const meta = kindMeta(e.kind, e.detail);
          const sev = SEVERITY_STYLE[meta.severity];
          const { cause, action } = describeEvent(e.kind, e.detail);
          return (
            <li
              key={e.id}
              className="flex items-start justify-between gap-x-4 border-t border-[var(--hairline-soft)] py-3 first:border-t-0"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{meta.label}</span>
                  <Pill tone={sev.tone} shape>
                    {sev.word}
                  </Pill>
                </div>
                <p className="mt-0.5 text-xs text-[var(--muted)]">
                  {cause ? `${cause}${action ? ` — ${action}` : ''}` : meta.hint}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <time dateTime={e.time} className="q-val block text-sm">
                  {fmtEventTime(e.time)}
                </time>
                <span className="block text-xs text-[var(--muted)]">{fmtAgo(e.time)}</span>
              </div>
            </li>
          );
        })}
      </ul>
      {q.hasNextPage && (
        <Button
          className="mt-3"
          disabled={q.isFetchingNextPage}
          onClick={() => void q.fetchNextPage()}
        >
          {q.isFetchingNextPage ? 'Loading…' : 'Load older events'}
        </Button>
      )}
    </Panel>
  );
}
