import { useState } from 'react';
import { PanelLeft } from 'lucide-react';
import { Button, EmptyState, Skeleton } from '@/design';
import { useSiteSettings } from '@/shared/api/queries';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { LibraryPanel, type LibraryEntry } from '@/shared/library';
import { DashboardRenderer } from './DashboardRenderer';
import {
  PLANT_SUMMARY_ID,
  PLANT_SUMMARY_NAME,
  buildPlantSummary,
  plantSummaryMode,
} from './plantSummary';
import './dashboards.css';

/** System dashboards ship in code. Shared and My stay empty until library persistence arrives (A19). */
const SYSTEM: LibraryEntry[] = [
  { id: PLANT_SUMMARY_ID, name: PLANT_SUMMARY_NAME, kind: 'dashboard' },
];

function Banner({ mode }: { mode: 'empty' | 'no_meters' }) {
  return (
    <div className="dash-banner" role="status">
      <EmptyState
        title={
          mode === 'empty'
            ? 'The site hierarchy has not been set up yet'
            : 'No meters are placed in the site hierarchy yet'
        }
        description="An engineer builds the hierarchy in Setup › Hierarchy. Until then this page lists every enabled meter."
      />
    </div>
  );
}

/** Dashboards activity: the library on the left, the selected dashboard on the 12-column grid. */
export function DashboardsPage() {
  const [selected, setSelected] = useState(PLANT_SUMMARY_ID);
  const [libOpen, setLibOpen] = useState(false);
  const h = useHierarchy();
  const settings = useSiteSettings(h.data?.siteId);
  const settled = !h.isPending && (!h.data || !settings.isPending);

  let body;
  if (h.isError)
    body = (
      <div role="alert">
        <EmptyState
          title="Could not load the site hierarchy"
          description={h.error instanceof Error ? h.error.message : 'Request failed'}
          action={<Button onClick={() => void h.refetch()}>Try again</Button>}
        />
      </div>
    );
  else if (!settled)
    body = (
      <div role="status" aria-label="Loading dashboard" className="dash-loading">
        <Skeleton height={120} />
        <Skeleton height={120} />
      </div>
    );
  else {
    const mode = plantSummaryMode(h.data);
    // A failed settings request is treated as "not set"; the MDI gadget says so instead of guessing.
    const doc = buildPlantSummary({
      hierarchy: h.data,
      contractMdiKw: settings.data?.contractMdiKw ?? null,
    });
    body = (
      <>
        {mode !== 'ready' && <Banner mode={mode} />}
        <DashboardRenderer doc={doc} />
      </>
    );
  }

  return (
    <div className="dash">
      <aside
        className="dash-lib"
        data-open={libOpen ? 'true' : 'false'}
        aria-label="Dashboard library"
      >
        <LibraryPanel
          title="Dashboards"
          system={SYSTEM}
          selectedId={selected}
          onSelect={(e) => {
            setSelected(e.id);
            setLibOpen(false);
          }}
        />
      </aside>
      <div className="dash-main">
        <div className="dash-head">
          <h1>{PLANT_SUMMARY_NAME}</h1>
          <span className="dash-sub">System dashboard · read-only</span>
          <button
            type="button"
            className="q-btn sm dash-lib-toggle"
            aria-expanded={libOpen}

            onClick={() => setLibOpen((o) => !o)}
          >
            <PanelLeft size={14} aria-hidden="true" /> Library
          </button>
        </div>
        {body}
      </div>
    </div>
  );
}
