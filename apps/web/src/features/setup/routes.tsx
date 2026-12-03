import { Navigate, type RouteObject } from 'react-router-dom';
import { lazyPage } from '@/shared/lazy';

const HierarchyPage = lazyPage(() => import('./hierarchy/HierarchyPage'), 'HierarchyPage', [
  '/setup',
]);
const SiteSettingsPage = lazyPage(() => import('./settings/SiteSettingsPage'), 'SiteSettingsPage', [
  '/setup',
]);
const SetupLayout = lazyPage(() => import('./SetupLayout'), 'SetupLayout', ['/setup']);
import { usersRoutes } from './users/routes';

/** Setup activity: every sub-page shares one layout with the sub-navigation. */
export const setupRoutes: RouteObject[] = [
  {
    element: <SetupLayout />,
    children: [
      { path: '/setup', element: <Navigate to="/setup/hierarchy" replace /> },
      { path: '/setup/hierarchy', element: <HierarchyPage /> },
      { path: '/setup/settings', element: <SiteSettingsPage /> },
      ...usersRoutes,
    ],
  },
];
