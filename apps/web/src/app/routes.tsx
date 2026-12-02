import { createBrowserRouter } from 'react-router-dom';
import { energyRoutes } from '@/features/energy/routes';
import { eventsRoutes } from '@/features/events/routes';
import { meterRoutes } from '@/features/meters/routes';
import { OverviewPage } from '@/features/overview/OverviewPage';
import { overviewRoutes } from '@/features/overview/routes';
import { Shell } from './Shell';

/** Each feature exports its own route array; compose them here and add a nav entry in Shell.tsx. */
export const router = createBrowserRouter([
  {
    element: <Shell />,
    children: [
      ...overviewRoutes,
      ...meterRoutes,
      ...energyRoutes,
      ...eventsRoutes,
      { path: '*', element: <OverviewPage /> },
    ],
  },
]);
