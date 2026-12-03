import { Button, EmptyState } from '@/design';
import { useSiteSettings } from '@/shared/api/queries';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { DashboardsWorkspace, type SystemDashboard } from './DashboardsWorkspace';
import {
  PLANT_SUMMARY_ID,
  PLANT_SUMMARY_NAME,
  buildPlantSummary,
  plantSummaryMode,
} from './plantSummary';
import './dashboards.css';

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

/**
 * Dashboards activity (A16 owns the page, A19 the library flows): System dashboards ship in code
 * (Plant Summary, built from the hierarchy and site settings); Shared and My come from the library and
 * can be edited, saved, renamed and deleted by role.
 */
export function DashboardsPage() {
  const h = useHierarchy();
  const settings = useSiteSettings(h.data?.siteId);
  const settled = !h.isPending && (!h.data || !settings.isPending);

  const plant: SystemDashboard = { id: PLANT_SUMMARY_ID, name: PLANT_SUMMARY_NAME, doc: null };
  if (h.isError) {
    plant.error = (
      <EmptyState
        title="Could not load the site hierarchy"
        description={h.error instanceof Error ? h.error.message : 'Request failed'}
        action={<Button onClick={() => void h.refetch()}>Try again</Button>}
      />
    );
  } else if (!settled) {
    plant.loading = true;
  } else {
    const mode = plantSummaryMode(h.data);
    // A failed settings request is treated as "not set"; the MDI gadget says so instead of guessing.
    plant.doc = buildPlantSummary({
      hierarchy: h.data,
      contractMdiKw: settings.data?.contractMdiKw ?? null,
    });
    if (mode !== 'ready') plant.notice = <Banner mode={mode} />;
  }

  return <DashboardsWorkspace systemDashboards={[plant]} />;
}
