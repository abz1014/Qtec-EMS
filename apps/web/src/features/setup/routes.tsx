import { lazy, Suspense } from 'react';
import { Navigate, type RouteObject } from 'react-router-dom';
import { SetupLayout } from './SetupLayout';
import { usersRoutes } from './users/routes';

const HierarchyPage = lazy(() =>
  import('./hierarchy/HierarchyPage').then((m) => ({ default: m.HierarchyPage })),
);
const SiteSettingsPage = lazy(() =>
  import('./settings/SiteSettingsPage').then((m) => ({ default: m.SiteSettingsPage })),
);
const AlarmRulesPage = lazy(() =>
  import('./alarms/AlarmRulesPage').then((m) => ({ default: m.AlarmRulesPage })),
);

/** Setup activity: every sub-page shares one layout with the sub-navigation. */
export const setupRoutes: RouteObject[] = [
  {
    element: <SetupLayout />,
    children: [
      { path: '/setup', element: <Navigate to="/setup/hierarchy" replace /> },
      {
        path: '/setup/hierarchy',
        element: (
          <Suspense fallback={null}>
            <HierarchyPage />
          </Suspense>
        ),
      },
      {
        path: '/setup/settings',
        element: (
          <Suspense fallback={null}>
            <SiteSettingsPage />
          </Suspense>
        ),
      },
      {
        path: '/setup/alarms',
        element: (
          <Suspense fallback={null}>
            <AlarmRulesPage />
          </Suspense>
        ),
      },
      ...usersRoutes,
    ],
  },
];
