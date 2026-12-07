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
 * R13: hierarchy, settings, alarms and users have no v2 page yet, so they keep the legacy `SetupLayout` frame
 * (inside the v2 shell) until Wave 4. Do not widen this list without a v2 page behind it.
 */
/** Setup pages of the redesign: they render without the legacy sub-navigation (R1b, K2 own the entries). */
const isV2SetupPage = (pathname: string) =>
  /^\/setup\/?$|^\/setup\/(audit|tariff|weather)\/?$/.test(pathname);

/**
 * Setup activity: every legacy sub-page shares one layout with the sub-navigation. `/setup` is the Setup home
 * in the redesign (a redirect to Hierarchy otherwise); audit, tariff and weather are new pages that render
 * in both (inside the legacy layout in v1).
 */
export const setupRoutes: RouteObject[] = [
  {
    element: <V2Switch v1={<SetupLayout />} v2={<Outlet />} v2When={isV2SetupPage} />,
    children: [
      {
        path: '/setup',
        element: <V2Switch v1={<Navigate to="/setup/hierarchy" replace />} v2={<V2Entry />} />,
      },
      { path: '/setup/hierarchy', element: <HierarchyPage /> },
      { path: '/setup/settings', element: <SiteSettingsPage /> },
      { path: '/setup/alarms', element: <AlarmRulesPage /> },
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
        path: '/setup/weather',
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
