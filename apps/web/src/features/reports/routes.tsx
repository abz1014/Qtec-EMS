import { Navigate, type RouteObject } from 'react-router-dom';
import { V2Entry } from '@/app/shell/V2Entry';
import { V2Switch } from '@/app/shell/V2Switch';
import { lazyPage } from '@/shared/lazy';

const SavedReportsPage = lazyPage(() => import('./SavedReportsPage'), 'SavedReportsPage', [
  '/saved-reports',
]);
const SavedReportPage = lazyPage(() => import('./SavedReportsPage'), 'SavedReportPage');

/**
 * Each report template has its own route under /reports; the library panel lists them. Reports has no legacy screen,
 * so both addresses open the new report whatever `?ui=` says. Saved Reports still has its legacy screen.
 */
export const reportsRoutes: RouteObject[] = [
  { path: '/reports', element: <Navigate to="/reports/energy-usage" replace /> },
  { path: '/reports/energy-usage', element: <V2Entry /> },
  { path: '/saved-reports', element: <V2Switch v1={<SavedReportsPage />} v2={<V2Entry />} /> },
  { path: '/saved-reports/:id', element: <V2Switch v1={<SavedReportPage />} v2={<V2Entry />} /> },
];
