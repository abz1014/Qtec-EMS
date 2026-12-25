import { Navigate, Outlet, type RouteObject } from 'react-router-dom';
import { RequireRole } from '@/app/auth';
import { V2Entry } from '@/app/shell/V2Entry';
import { V2Switch } from '@/app/shell/V2Switch';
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

/**
 * Setup activity. In v1 every sub-page shares `SetupLayout` (sub-navigation). In the redesign each page is a
 * v2 entry in `V2Entry.tsx` and brings its own frame (X4.5a, X4.5b). The v1 screens stay as the `v1` side of each switch until the v1 retirement.
 */
export const setupRoutes: RouteObject[] = [
  {
    element: <V2Switch v1={<SetupLayout />} v2={<Outlet />} />,
    children: [
      {
        path: '/setup',
        element: <V2Switch v1={<Navigate to="/setup/hierarchy" replace />} v2={<V2Entry />} />,
      },
      {
        path: '/setup/hierarchy',
        element: <V2Switch v1={<HierarchyPage />} v2={<V2Entry />} />,
      },
      {
        path: '/setup/settings',
        element: <V2Switch v1={<SiteSettingsPage />} v2={<V2Entry />} />,
      },
      {
        path: '/setup/alarms',
        element: <V2Switch v1={<AlarmRulesPage />} v2={<V2Entry />} />,
      },
      {
        path: '/setup/security',
        element: (
          <RequireRole permission="security.manage">
            <V2Entry />
          </RequireRole>
        ),
      },
      {
        path: '/setup/audit',
        element: (
          <RequireRole permission="audit.read">
            <V2Entry />
          </RequireRole>
        ),
      },
      {
        path: '/setup/tariff',
        element: (
          <RequireRole permission="data.read">
            <V2Entry />
          </RequireRole>
        ),
      },
      {
        path: '/setup/utility-connection',
        element: (
          <RequireRole permission="data.read">
            <V2Entry />
          </RequireRole>
        ),
      },
      {
        path: '/setup/production-day',
        element: (
          <RequireRole permission="data.read">
            <V2Entry />
          </RequireRole>
        ),
      },
      {
        path: '/setup/held-energy',
        element: (
          <RequireRole permission="data.read">
            <V2Entry />
          </RequireRole>
        ),
      },
      {
        path: '/setup/weather',
        element: (
          <RequireRole permission="data.read">
            <V2Entry />
          </RequireRole>
        ),
      },
      {
        path: '/setup/kpi-inputs',
        element: (
          <RequireRole permission="data.read">
            <V2Entry />
          </RequireRole>
        ),
      },
      ...usersRoutes,
    ],
  },
];
