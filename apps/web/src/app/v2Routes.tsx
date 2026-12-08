import type { RouteObject } from 'react-router-dom';
import { lazyPage } from '@/shared/lazy';
import { Navigate } from 'react-router-dom';
import { V2_HOME } from './legacyLinks';
import { V2Only } from './shell/V2Page';

// Dev-only fidelity pages (mock builds). The condition is a build-time constant, so the chunk is dropped
// from production bundles.
const FidelityPage =
  import.meta.env.VITE_MOCK === '1'
    ? lazyPage(() => import('@/dev/fidelity/FidelityPage'), 'default')
    : null;

const DashboardsPage = lazyPage(
  () => import('@/features/dashboards/DashboardsPage'),
  'DashboardsPage',
);

/**
 * Real-path versions of the mockup's hash routes that have no legacy page yet. Until a tab's `UI_V2`
 * flag (or `?ui=v2`) is on they behave as before (static paths win over these dynamic ones).
 */
export const v2Routes: RouteObject[] = [
  { path: '/whats-new', element: <V2Only /> },
  { path: '/whats-new/:id', element: <V2Only /> },
  // /dashboards/<folder>/<item>: v1 sent every two-segment path to the dashboards splat page.
  {
    path: '/dashboards/:folder/:item',
    element: <V2Only fallback={<DashboardsPage />} unknown={<Navigate to={V2_HOME} replace />} />,
  },
  { path: '/diagrams/device/:meterId', element: <V2Only /> },
  { path: '/diagrams/:id', element: <V2Only /> },
  { path: '/trends/my/:id', element: <V2Only /> },
  { path: '/trends/:id', element: <V2Only /> },
  { path: '/alarms/incidents/:id', element: <V2Only /> },
  { path: '/alarms/views/:id', element: <V2Only /> },
  { path: '/alarms/:id', element: <V2Only /> },
  { path: '/reports/:id', element: <V2Only /> },
  ...(FidelityPage ? [{ path: '/__fidelity/:id', element: <FidelityPage /> }] : []),
];
