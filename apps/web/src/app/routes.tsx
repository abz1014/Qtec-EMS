import { createBrowserRouter, Navigate, useParams, type RouteObject } from 'react-router-dom';
import { dashboardsRoutes } from '@/features/dashboards/routes';
import { energyRoutes } from '@/features/energy/routes';
import { eventsRoutes } from '@/features/events/routes';
import { diagramsRoutes } from '@/features/diagrams/routes';
import { overviewRoutes } from '@/features/overview/routes';
import { reportsRoutes } from '@/features/reports/routes';
import { accountRoutes } from '@/features/account/routes';
import { usersRoutes } from '@/features/setup/users/routes';
import { AuthRoot, LoginPage, RequireAuth } from './auth';
import { SourcesPreviewPage } from '@/shared/hierarchy/SourcesPreviewPage';
import { Shell } from './Shell';

function LegacyMeter() {
  const { id = '' } = useParams();
  return <Navigate to={`/diagrams/devices/${encodeURIComponent(id)}`} replace />;
}

/** Old bookmarks keep working (strangler migration, DOC-003 section 4). */
export const legacyRedirects: RouteObject[] = [
  { path: '/', element: <Navigate to="/dashboards" replace /> },
  { path: '/meters', element: <Navigate to="/diagrams" replace /> },
  { path: '/meters/:id', element: <LegacyMeter /> },
  { path: '/energy', element: <Navigate to="/trends/energy" replace /> },
  { path: '/events', element: <Navigate to="/alarms/events" replace /> },
  // Activity landings that have a single page for now.
  { path: '/trends', element: <Navigate to="/trends/energy" replace /> },
  { path: '/alarms', element: <Navigate to="/alarms/events" replace /> },
];

/** Each feature exports its own route array; compose them here and add a nav entry in nav.ts. */
export const appRoutes: RouteObject[] = [
  {
    element: <AuthRoot />,
    children: [
      { path: '/login', element: <LoginPage /> },
      {
        element: <RequireAuth />,
        children: [
          {
            element: <Shell />,
            children: [
              ...overviewRoutes,
              ...dashboardsRoutes,
              ...diagramsRoutes,
              ...energyRoutes,
              ...eventsRoutes,
              ...reportsRoutes,
              ...usersRoutes,
              ...accountRoutes,
              ...legacyRedirects,
              ...(import.meta.env.VITE_MOCK === '1'
                ? [{ path: '/dev/sources', element: <SourcesPreviewPage /> }]
                : []),
              { path: '*', element: <Navigate to="/dashboards" replace /> },
            ],
          },
        ],
      },
    ],
  },
];

export const createAppRouter = () => createBrowserRouter(appRoutes);
