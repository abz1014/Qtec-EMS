import { lazy, Suspense } from 'react';
import { Navigate, type RouteObject } from 'react-router-dom';
import { EventsPage } from '@/features/events/EventsPage';
import { AlarmsLayout } from './AlarmsLayout';

// The alarm pages load on demand so they stay out of the entry chunk.
const ActiveAlarmsPage = lazy(() =>
  import('./ActiveAlarmsPage').then((m) => ({ default: m.ActiveAlarmsPage })),
);
const AlarmHistoryPage = lazy(() =>
  import('./AlarmHistoryPage').then((m) => ({ default: m.AlarmHistoryPage })),
);

/** Alarms activity: Active alarms, Alarm history and Events share one layout and sub-navigation. */
export const alarmsRoutes: RouteObject[] = [
  {
    element: <AlarmsLayout />,
    children: [
      { path: '/alarms', element: <Navigate to="/alarms/active" replace /> },
      {
        path: '/alarms/active',
        element: (
          <Suspense fallback={null}>
            <ActiveAlarmsPage />
          </Suspense>
        ),
      },
      {
        path: '/alarms/history',
        element: (
          <Suspense fallback={null}>
            <AlarmHistoryPage />
          </Suspense>
        ),
      },
      { path: '/alarms/events', element: <EventsPage /> },
    ],
  },
];
