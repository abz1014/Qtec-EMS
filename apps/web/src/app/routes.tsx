import { Suspense, type ReactNode } from 'react';
import { createBrowserRouter, Navigate, useParams, type RouteObject } from 'react-router-dom';
import { dashboardsRoutes } from '@/features/dashboards/routes';
import { trendsRoutes } from '@/features/trends/routes';
import { alarmsRoutes } from '@/features/alarms/routes';
import { diagramsRoutes } from '@/features/diagrams/routes';
import { reportsRoutes } from '@/features/reports/routes';
import { accountRoutes } from '@/features/account/routes';
import { setupRoutes } from '@/features/setup/routes';
import { AuthRoot, RequireAuth } from './auth';
import { lazyPage } from '@/shared/lazy';
import { RouteSkeleton } from '@/design';
import { RouteError } from './chunkReload';
import { Shell } from './Shell';
import { V2Switch } from './shell/V2Switch';
import { HomeRedirect, ToV2Device, ToV2WithQuery } from './shell/V2Redirects';
import { v2Routes } from './v2Routes';

const LoginPage = lazyPage(() => import('./auth/LoginPage'), 'LoginPage', ['/login']);

const SourcesPreviewPage = lazyPage(
  () => import('@/shared/hierarchy/SourcesPreviewPage'),
  'SourcesPreviewPage',
);

function LegacyMeter() {
  const { id = '' } = useParams();
  return <Navigate to={`/diagrams/devices/${encodeURIComponent(id)}`} replace />;
}

const sw = (v1: ReactNode, v2: ReactNode) => <V2Switch v1={v1} v2={v2} />;

/** Old bookmarks keep working (strangler migration, DOC-003 section 4). */
export const legacyRedirects: RouteObject[] = [
  { path: '/', element: <HomeRedirect /> },
  {
    path: '/meters',
    element: sw(<Navigate to="/diagrams" replace />, <Navigate to="/diagrams/one-line" replace />),
  },
  { path: '/meters/:id', element: sw(<LegacyMeter />, <ToV2Device />) },
  {
    path: '/energy',
    element: sw(
      <Navigate to="/trends/energy" replace />,
      <ToV2WithQuery to="/trends/energy-meter" />,
    ),
  },
  {
    path: '/events',
    element: sw(<Navigate to="/alarms/events" replace />, <ToV2WithQuery to="/alarms/events" />),
  },
  // Activity landings that have a single page for now.
  {
    path: '/trends',
    element: (
      <V2Switch
        v1={<Navigate to="/trends/energy" replace />}
        v2={<Navigate to="/trends/site-load" replace />}
      />
    ),
  },
];

/** Each feature exports its own route array; compose them here and add a nav entry in nav.ts. */
export const appRoutes: RouteObject[] = [
  {
    element: <AuthRoot />,
    errorElement: <RouteError />,
    children: [
      {
        path: '/login',
        element: (
          <Suspense fallback={<RouteSkeleton />}>
            <LoginPage />
          </Suspense>
        ),
      },
      {
        element: <RequireAuth />,
        children: [
          {
            element: <Shell />,
            children: [
              ...dashboardsRoutes,
              ...diagramsRoutes,
              ...trendsRoutes,
              ...alarmsRoutes,
              ...reportsRoutes,
              ...setupRoutes,
              ...accountRoutes,
              ...v2Routes,
              ...legacyRedirects,
              ...(import.meta.env.VITE_MOCK === '1'
                ? [{ path: '/dev/sources', element: <SourcesPreviewPage /> }]
                : []),
              { path: '*', element: <HomeRedirect /> },
            ],
          },
        ],
      },
    ],
  },
];

/** Opt in to React Router v7 behaviour now so the v6 future-flag warnings never reach the console. */
export const ROUTER_FUTURE = {
  v7_relativeSplatPath: true,
  v7_fetcherPersist: true,
  v7_normalizeFormMethod: true,
  v7_partialHydration: true,
  v7_skipActionErrorRevalidation: true,
} as const;

export const createAppRouter = () => createBrowserRouter(appRoutes, { future: ROUTER_FUTURE });
