import { useMemo } from 'react';
import { useOverview } from '@/shared/api/queries';
import { Card } from '@/shared/ui';
import { useLiveStore } from '@/shared/live/store';
import { useOverviewRefetchMs } from '@/shared/live/useLive';
import { useTheme } from '@/app/theme';
import { MeterCard } from './MeterCard';
import { SiteHero } from './SiteHero';
import { buildRows, computeTotals, sumHistories } from './model';

export function OverviewPage() {
  const refetchMs = useOverviewRefetchMs();
  const overview = useOverview({ refetchMs });
  const live = useLiveStore((s) => s.devices);
  const history = useLiveStore((s) => s.history);
  const { theme } = useTheme();

  const rows = useMemo(() => buildRows(overview.data, live), [overview.data, live]);
  const totals = useMemo(() => computeTotals(rows), [rows]);
  const siteHistory = useMemo(
    () => sumHistories(rows.filter((r) => r.online).map((r) => history[r.id] ?? [])),
    [rows, history],
  );

  if (overview.isPending) {
    return (
      <p role="status" className="p-8 text-dim">
        Loading meters…
      </p>
    );
  }
  if (overview.isError && !overview.data) {
    return (
      <Card className="mx-auto mt-16 max-w-xl p-8" role="alert">
        <h2 className="font-display text-xl font-semibold">Can't load the overview</h2>
        <p className="mt-2 text-sm text-dim">
          {overview.error.message}. Retrying automatically every 5 seconds.
        </p>
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      <h1 className="sr-only">Overview</h1>
      <SiteHero totals={totals} history={siteHistory} theme={theme} />
      {rows.length === 0 ? (
        <Card className="p-8 text-center text-dim">No meters are configured yet.</Card>
      ) : (
        <div className="stagger grid grid-cols-[repeat(auto-fill,minmax(min(100%,340px),1fr))] gap-5">
          {rows.map((r) => (
            <MeterCard key={r.id} row={r} />
          ))}
        </div>
      )}
    </div>
  );
}
