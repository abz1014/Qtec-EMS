import type { RouteObject } from 'react-router-dom';
import { lazyPage } from '@/shared/lazy';

const EventsPage = lazyPage(() => import('./EventsPage'), 'EventsPage', ['/alarms']);

export const eventsRoutes: RouteObject[] = [{ path: '/alarms/events', element: <EventsPage /> }];
