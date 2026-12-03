import type { RouteObject } from 'react-router-dom';
import { lazyPage } from '@/shared/lazy';

const ReportsLanding = lazyPage(() => import('./ReportsLanding'), 'ReportsLanding', ['/reports']);
const EnergyUsagePage = lazyPage(() => import('./energy-usage/EnergyUsagePage'), 'EnergyUsagePage');
const SavedReportsPage = lazyPage(() => import('./SavedReportsPage'), 'SavedReportsPage', [
  '/saved-reports',
]);
const SavedReportPage = lazyPage(() => import('./SavedReportsPage'), 'SavedReportPage');

/** Reports lists templates; each template has its own route under /reports. */
export const reportsRoutes: RouteObject[] = [
  { path: '/reports', element: <ReportsLanding /> },
  { path: '/reports/energy-usage', element: <EnergyUsagePage /> },
  { path: '/saved-reports', element: <SavedReportsPage /> },
  { path: '/saved-reports/:id', element: <SavedReportPage /> },
];
