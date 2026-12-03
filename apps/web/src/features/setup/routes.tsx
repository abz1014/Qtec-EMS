import { Navigate, type RouteObject } from 'react-router-dom';
import { lazyPage } from '@/shared/lazy';
import { usersRoutes } from './users/routes';

const HierarchyPage = lazyPage(() => import('./hierarchy/HierarchyPage'), 'HierarchyPage', [
  '/setup',
]);
const SiteSettingsPage = lazyPage(() => import('./settings/SiteSettingsPage'), 'SiteSettingsPage', [
  '/setup',
]);
const AlarmRulesPage = lazyPage(() => import('./alarms/AlarmRulesPage'), 'AlarmRulesPage');
const SetupLayout = lazyPage(() => import('./SetupLayout'), 'SetupLayout', ['/setup']);

/** Setup activity: every sub-page shares one layout with the sub-navigation. */
export const setupRoutes: RouteObject[] = [
  {
    element: <SetupLayout />,
    children: [
      { path: '/setup', element: <Navigate to="/setup/hierarchy" replace /> },
      { path: '/setup/hierarchy', element: <HierarchyPage /> },
      { path: '/setup/settings', element: <SiteSettingsPage /> },
      { path: '/setup/alarms', element: <AlarmRulesPage /> },
      ...usersRoutes,
    ],
  },
];
