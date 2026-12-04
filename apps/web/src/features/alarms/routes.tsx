import { Navigate, Outlet, type RouteObject } from 'react-router-dom';
import { V2Entry } from '@/app/shell/V2Entry';
import { V2Switch } from '@/app/shell/V2Switch';
import { lazyPage } from '@/shared/lazy';

const AlarmsLayout = lazyPage(() => import('./AlarmsLayout'), 'AlarmsLayout', ['/alarms']);
const ActiveAlarmsPage = lazyPage(() => import('./ActiveAlarmsPage'), 'ActiveAlarmsPage', [
  '/alarms',
]);
const AlarmHistoryPage = lazyPage(() => import('./AlarmHistoryPage'), 'AlarmHistoryPage');
const EventsPage = lazyPage(() => import('@/features/events/EventsPage'), 'EventsPage');

const v2 = <V2Entry />;

/**
 * Alarms activity: Active alarms, Alarm history and Events share one layout and sub-navigation. In the
 * redesign (`?ui=v2`) the same paths render the v2 entry (L1) without the legacy layout.
 */
export const alarmsRoutes: RouteObject[] = [
  {
    element: <V2Switch v1={<AlarmsLayout />} v2={<Outlet />} />,
    children: [
      { path: '/alarms', element: <Navigate to="/alarms/active" replace /> },
      { path: '/alarms/active', element: <V2Switch v1={<ActiveAlarmsPage />} v2={v2} /> },
      { path: '/alarms/history', element: <V2Switch v1={<AlarmHistoryPage />} v2={v2} /> },
      { path: '/alarms/events', element: <V2Switch v1={<EventsPage />} v2={v2} /> },
    ],
  },
];
