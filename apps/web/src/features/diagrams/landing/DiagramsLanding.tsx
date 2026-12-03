import { lazy, Suspense, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Link } from 'react-router-dom';
import { EmptyState, Panel, Segmented, Skeleton } from '@/design';
import { meterAlarmBadges } from '@/features/alarms/model';
import {
  useActiveAlarms,
  useOverview,
  useTodayEnergy,
  withTodayEnergy,
} from '@/shared/api/queries';
import { SourcesPickerView, useHierarchy } from '@/shared/hierarchy';
import { useActiveSite } from '@/shared/site';
import { useLiveStore } from '@/shared/live/store';
import { useOverviewRefetchMs } from '@/shared/live/useLive';
import { buildRows } from '@/shared/live/meterRows';
import { DeviceCard } from './DeviceCard';
import { landingGroups } from './model';

// split out of the entry chunk: the single-line drawing is only needed on this view
const SingleLine = lazy(() =>
  import('../singleline/SingleLine').then((m) => ({ default: m.SingleLine })),
);

/** /diagrams: hierarchy tree (single select) plus device cards for the selected subtree. */
export function DiagramsLanding() {
  const [params, setParams] = useSearchParams();
  const selected = params.get('node');
  const view = params.get('view') === 'tree' ? 'tree' : 'line';
  const [showRetired, setShowRetired] = useState(false);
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
  const { siteId } = useActiveSite();
  const activeAlarms = useActiveAlarms(siteId);
  const alarmBadges = useMemo(
    () => meterAlarmBadges(activeAlarms.data?.items ?? []),
    [activeAlarms.data],
  );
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

  const setView = (v: 'line' | 'tree') =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (v === 'tree') n.set('view', 'tree');
        else n.delete('view');
        return n;
      },
      { replace: true },
    );

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Diagrams</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            Pick an area or meter to see the meters under it. Open a card for the full device page.
          </p>
        </div>
        <Segmented
          aria-label="Diagram view"
          value={view}
          onChange={setView}
          options={[
            { value: 'line', label: 'Single-line' },
            { value: 'tree', label: 'Tree' },
          ]}
        />
      </header>
      {hierarchy.isPending ? (
        <Skeleton height={240} />
      ) : hierarchy.isError || !hierarchy.data ? (
        <Panel role="alert">Could not load the hierarchy. {hierarchy.error?.message}</Panel>
      ) : (
        <div className="space-y-4">
          {view === 'line' && (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,240px)]">
              <Panel title="Single-line">
                <label className="mb-2 flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={showRetired}
                    onChange={(e) => setShowRetired(e.target.checked)}
                  />
                  Show retired meters
                </label>
                <Suspense fallback={<Skeleton height={240} />}>
                  <SingleLine
                    hierarchy={hierarchy.data}
                    rows={byId}
                    showRetired={showRetired}
                    selected={selected}
                    onSelect={(id) => select(id ? [id] : [])}
                    alarms={alarmBadges}
                  />
                </Suspense>
              </Panel>
              <Panel title="Unassigned meters">
                {hierarchy.data.unassigned.length === 0 ? (
                  <p className="text-sm text-[var(--muted)]">Every enabled meter is placed.</p>
                ) : (
                  <ul className="space-y-1 text-sm" aria-label="Unassigned meters">
                    {hierarchy.data.unassigned.map((d) => (
                      <li key={d.id}>
                        <Link
                          className="underline"
                          to={`/diagrams/devices/${encodeURIComponent(d.id)}`}
                        >
                          {d.name}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            </div>
          )}
          <div
            className={
              view === 'tree' ? 'grid gap-4 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]' : ''
            }
          >
            {view === 'tree' && (
              <Panel title="Hierarchy">
                <SourcesPickerView
                  hierarchy={hierarchy.data}
                  value={selected ? [selected] : []}
                  onChange={select}
                  multiple={false}
                  label="Hierarchy"
                />
              </Panel>
            )}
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
        </div>
      )}
    </div>
  );
}
