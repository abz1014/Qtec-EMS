import type { RouteObject } from 'react-router-dom';
import { OverviewPage } from './OverviewPage';

/** Overview content is mounted as the Dashboards activity for now (A12+ replaces it). */
export const overviewRoutes: RouteObject[] = [{ path: '/dashboards', element: <OverviewPage /> }];
