import { Navigate, type RouteObject } from 'react-router-dom';
import { AlarmRulesPage } from './alarms/AlarmRulesPage';
import { HierarchyPage } from './hierarchy/HierarchyPage';
import { SiteSettingsPage } from './settings/SiteSettingsPage';
import { SetupLayout } from './SetupLayout';
import { usersRoutes } from './users/routes';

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
