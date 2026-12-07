import type { RouteObject } from 'react-router-dom';
import { V2Switch } from '@/app/shell/V2Switch';
import { ToV2Dashboard } from '@/app/shell/V2Redirects';
import { lazyPage } from '@/shared/lazy';

const DashboardsPage = lazyPage(() => import('./DashboardsPage'), 'DashboardsPage', [
  '/dashboards',
]);

/** The Dashboards activity (Plant Summary by default). Replaces the Overview page (A16). */
export const dashboardsRoutes: RouteObject[] = [
  // the splat carries /dashboards/:id/gadgets/:gadgetId, a gadget's detail overlay
  { path: '/dashboards/*', element: <V2Switch v1={<DashboardsPage />} v2={<ToV2Dashboard />} /> },
];
