import { useQuery } from '@tanstack/react-query';
import { api } from '@/shared/api/client';
import { libraryKey } from '@/shared/library/useLibrary';
import type { UiTab } from '../../uiFlags';
import { buildAlarmsSource } from './sources/alarms';
import { buildDashboardsSource } from './sources/dashboards';
import { buildDiagramsSource } from './sources/diagrams';
import { buildReportsSource } from './sources/reports';
import { buildSavedReportsSource } from './sources/saved-reports';
import { buildTrendsSource } from './sources/trends';
import { buildWhatsNewSource } from './sources/whats-new';
import type { LibrarySource, StoredLibrary } from './sources/types';

export type { LibrarySource, StoredLibrary } from './sources/types';

/**
 * Library source dispatcher (scaffold X2.0 keeps this file and `sources/diagrams.ts`). One module per tab,
 * owned by the task that builds the tab:
 *   sources/dashboards.ts: D5     sources/trends.ts: T1     sources/alarms.ts: L1
 *   sources/{reports,saved-reports,whats-new}.ts: R1a        sources/diagrams.ts: X2.0
 */
export function buildSource(tab: UiTab, stored: StoredLibrary): LibrarySource | null {
  switch (tab) {
    case 'dashboards':
      return buildDashboardsSource(stored);
    case 'diagrams':
      return buildDiagramsSource();
    case 'trends':
      return buildTrendsSource();
    case 'alarms':
      return buildAlarmsSource();
    case 'reports':
      return buildReportsSource();
    case 'saved-reports':
      return buildSavedReportsSource();
    case 'whats-new':
      return buildWhatsNewSource();
    default:
      return null;
  }
}

/** Library source for a tab. Only the dashboards tab reads stored items today. */
export function useLibrarySource(tab: UiTab): LibrarySource | null {
  const q = useQuery({
    queryKey: libraryKey('dashboard'),
    queryFn: ({ signal }) => api.library({ kind: 'dashboard' }, signal),
    staleTime: 10_000,
    enabled: tab === 'dashboards',
  });
  return buildSource(
    tab,
    q.data ? { mine: q.data.mine, shared: q.data.shared, system: q.data.system } : null,
  );
}
