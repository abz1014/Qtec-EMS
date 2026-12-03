import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { EmptyState, Panel, Skeleton } from '@/design';
import { useOverview, useTodayEnergy, withTodayEnergy } from '@/shared/api/queries';
import { SourcesPickerView, useHierarchy } from '@/shared/hierarchy';
import { useLiveStore } from '@/shared/live/store';
import { useOverviewRefetchMs } from '@/shared/live/useLive';
import { buildRows } from '@/shared/live/meterRows';
import { DeviceCard } from './DeviceCard';
import { landingGroups } from './model';

/** /diagrams: hierarchy tree (single select) plus device cards for the selected subtree. */
export function DiagramsLanding() {
  const [params, setParams] = useSearchParams();
  const selected = params.get('node');
  const hierarchy = useHierarchy();
  const overview = useOverview({ refetchMs: useOverviewRefetchMs() });
  const live = useLiveStore((s) => s.devices);
  const today = useTodayEnergy();
  const rows = useMemo(
    () =>
      buildRows(
        overview.data && {
          ...overview.data,
          devices: withTodayEnergy(overview.data.devices, today),
        },
        live,
      ),
    [overview.data, today, live],
  );
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const groups = useMemo(
    () => (hierarchy.data ? landingGroups(hierarchy.data, selected) : []),
    [hierarchy.data, selected],
  );

  const select = (next: string[]) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (next[0]) n.set('node', next[0]);
        else n.delete('node');
        return n;
      },
      { replace: false },
    );

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Diagrams</h1>
        <p className="mt-1 text-sm text-[var(--muted)]">
          Pick an area or meter to see the meters under it. Open a card for the full device page.
        </p>
      </header>
      {hierarchy.isPending ? (
        <Skeleton height={240} />
      ) : hierarchy.isError || !hierarchy.data ? (
        <Panel role="alert">Could not load the hierarchy. {hierarchy.error?.message}</Panel>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
          <Panel title="Hierarchy">
            <SourcesPickerView
              hierarchy={hierarchy.data}
              value={selected ? [selected] : []}
              onChange={select}
              multiple={false}
              label="Hierarchy"
            />
          </Panel>
          <div className="min-w-0 space-y-5" aria-live="polite">
            {groups.length === 0 || groups.every((g) => g.cards.length === 0) ? (
              <EmptyState
                title="No meters here"
                description="Nothing is placed under this selection. Choose another node or clear the selection."
              />
            ) : (
              groups.map((g) => (
                <section key={g.id} aria-label={g.title}>
                  <h2 className="mb-2 text-sm font-semibold text-[var(--muted)]">
                    {g.title} <span className="font-normal">({g.cards.length})</span>
                  </h2>
                  <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-3">
                    {g.cards.map((c) => (
                      <DeviceCard key={c.deviceId} card={c} row={byId.get(c.deviceId)} />
                    ))}
                  </ul>
                </section>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
