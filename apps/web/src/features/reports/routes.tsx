import type { RouteObject } from 'react-router-dom';
import { EnergyUsagePage } from './energy-usage/EnergyUsagePage';
import { ReportsLanding } from './ReportsLanding';
import { SavedReportPage, SavedReportsPage } from './SavedReportsPage';

/** Reports lists templates; each template has its own route under /reports. */
export const reportsRoutes: RouteObject[] = [
  { path: '/reports', element: <ReportsLanding /> },
  { path: '/reports/energy-usage', element: <EnergyUsagePage /> },
  { path: '/saved-reports', element: <SavedReportsPage /> },
  { path: '/saved-reports/:id', element: <SavedReportPage /> },
];
