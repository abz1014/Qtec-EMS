import { useEffect, useMemo } from 'react';
import { api } from '@/shared/api/client';
import { useOverview } from '@/shared/api/queries';
import { Card } from '@/shared/ui';
import { liveStore, useLiveStore } from '@/shared/live/store';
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

  // Backfill the last 5 minutes (1-minute averages) once per device so sparklines have a shape at load.
  const deviceIds = overview.data?.devices.map((d) => d.id).join(',') ?? '';
  useEffect(() => {
    if (!deviceIds) return;
    const ctl = new AbortController();
    const to = new Date();
    const from = new Date(to.getTime() - 5 * 60_000);
    for (const id of deviceIds.split(',')) {
      api
        .trend(
          id,
          'p_total',
          { from: from.toISOString(), to: to.toISOString(), maxPoints: 10 },
          ctl.signal,
        )
        .then((tr) =>
          liveStore.getState().seedHistory(
            id,
            tr.points.flatMap((p) =>
              p.avg === null ? [] : [{ t: Date.parse(p.ts) + 30_000, v: p.avg }],
            ),
          ),
        )
        .catch(() => undefined);
    }
    return () => ctl.abort();
  }, [deviceIds]);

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
