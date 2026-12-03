import type { RouteObject } from 'react-router-dom';
import { DashboardsPage } from './DashboardsPage';

/** The Dashboards activity (Plant Summary by default). Replaces the Overview page (A16). */
export const dashboardsRoutes: RouteObject[] = [
  // the splat carries /dashboards/:id/gadgets/:gadgetId, a gadget's detail overlay
  { path: '/dashboards/*', element: <DashboardsPage /> },
];
