import type { RouteObject } from 'react-router-dom';
import { MeterDetailPage } from './MeterDetailPage';
import { MetersIndex } from './MetersIndex';

/** Diagrams activity: the existing Meter Detail page is mounted as the device page. */
export const meterRoutes: RouteObject[] = [
  { path: '/diagrams', element: <MetersIndex /> },
  { path: '/diagrams/devices/:id', element: <MeterDetailPage /> },
];
