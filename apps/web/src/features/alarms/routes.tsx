import { Navigate, type RouteObject } from 'react-router-dom';
import { lazyPage } from '@/shared/lazy';

const AlarmsLayout = lazyPage(() => import('./AlarmsLayout'), 'AlarmsLayout', ['/alarms']);
const ActiveAlarmsPage = lazyPage(() => import('./ActiveAlarmsPage'), 'ActiveAlarmsPage', [
  '/alarms',
]);
const AlarmHistoryPage = lazyPage(() => import('./AlarmHistoryPage'), 'AlarmHistoryPage');
const EventsPage = lazyPage(() => import('@/features/events/EventsPage'), 'EventsPage');

/** Alarms activity: Active alarms, Alarm history and Events share one layout and sub-navigation. */
export const alarmsRoutes: RouteObject[] = [
  {
    element: <AlarmsLayout />,
    children: [
      { path: '/alarms', element: <Navigate to="/alarms/active" replace /> },
      { path: '/alarms/active', element: <ActiveAlarmsPage /> },
      { path: '/alarms/history', element: <AlarmHistoryPage /> },
      { path: '/alarms/events', element: <EventsPage /> },
    ],
  },
];
