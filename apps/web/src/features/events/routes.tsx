import type { RouteObject } from 'react-router-dom';
import { EventsPage } from './EventsPage';

export const eventsRoutes: RouteObject[] = [{ path: '/events', element: <EventsPage /> }];
