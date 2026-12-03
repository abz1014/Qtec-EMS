import { Navigate, type RouteObject } from 'react-router-dom';
import { EventsPage } from '@/features/events/EventsPage';
import { ActiveAlarmsPage } from './ActiveAlarmsPage';
import { AlarmHistoryPage } from './AlarmHistoryPage';
import { AlarmsLayout } from './AlarmsLayout';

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
