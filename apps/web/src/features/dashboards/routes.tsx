import type { RouteObject } from 'react-router-dom';
import { DashboardsWorkspace } from './DashboardsWorkspace';

/**
 * Saved dashboards (library persistence, A19). The Dashboards activity page (A16) owns /dashboards and
 * can mount DashboardsWorkspace with its system dashboards; until then it lives at /dashboards/library.
 */
export const dashboardsRoutes: RouteObject[] = [
  { path: '/dashboards/library', element: <DashboardsWorkspace /> },
];
