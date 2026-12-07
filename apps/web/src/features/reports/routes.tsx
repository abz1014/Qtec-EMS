import { Navigate, type RouteObject } from 'react-router-dom';
import { V2Entry } from '@/app/shell/V2Entry';
import { V2Switch } from '@/app/shell/V2Switch';
import { lazyPage } from '@/shared/lazy';

const ReportsLanding = lazyPage(() => import('./ReportsLanding'), 'ReportsLanding', ['/reports']);
const EnergyUsagePage = lazyPage(() => import('./energy-usage/EnergyUsagePage'), 'EnergyUsagePage');
const SavedReportsPage = lazyPage(() => import('./SavedReportsPage'), 'SavedReportsPage', [
  '/saved-reports',
]);
const SavedReportPage = lazyPage(() => import('./SavedReportsPage'), 'SavedReportPage');

/** Reports lists templates; each template has its own route under /reports. */
export const reportsRoutes: RouteObject[] = [
  {
    path: '/reports',
    element: (
      <V2Switch v1={<ReportsLanding />} v2={<Navigate to="/reports/energy-usage" replace />} />
    ),
  },
  {
    path: '/reports/energy-usage',
    element: <V2Switch v1={<EnergyUsagePage />} v2={<V2Entry />} />,
  },
  { path: '/saved-reports', element: <V2Switch v1={<SavedReportsPage />} v2={<V2Entry />} /> },
  { path: '/saved-reports/:id', element: <V2Switch v1={<SavedReportPage />} v2={<V2Entry />} /> },
];
