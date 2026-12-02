import { createBrowserRouter } from 'react-router-dom';
import { EnergyPage } from '@/features/energy/EnergyPage';
import { EventsPage } from '@/features/events/EventsPage';
import { MeterDetailPage } from '@/features/meters/MeterDetailPage';
import { MetersIndex } from '@/features/meters/MetersIndex';
import { OverviewPage } from '@/features/overview/OverviewPage';
import { Shell } from './Shell';

/** Add a route here and a nav entry in Shell.tsx. */
export const router = createBrowserRouter([
  {
    element: <Shell />,
    children: [
      { path: '/', element: <OverviewPage /> },
      { path: '/meters', element: <MetersIndex /> },
      { path: '/meters/:id', element: <MeterDetailPage /> },
      { path: '/energy', element: <EnergyPage /> },
      { path: '/events', element: <EventsPage /> },
      { path: '*', element: <OverviewPage /> },
    ],
  },
]);
