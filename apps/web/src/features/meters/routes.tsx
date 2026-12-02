import type { RouteObject } from 'react-router-dom';
import { MeterDetailPage } from './MeterDetailPage';
import { MetersIndex } from './MetersIndex';

export const meterRoutes: RouteObject[] = [
  { path: '/meters', element: <MetersIndex /> },
  { path: '/meters/:id', element: <MeterDetailPage /> },
];
