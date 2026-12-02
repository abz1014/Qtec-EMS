import type { RouteObject } from 'react-router-dom';
import { MetersIndex } from '@/features/meters/MetersIndex';
import { DevicePage } from './device/DevicePage';

/** Diagrams activity: landing (A17 replaces it) and the device page. */
export const diagramsRoutes: RouteObject[] = [
  { path: '/diagrams', element: <MetersIndex /> },
  { path: '/diagrams/devices/:id', element: <DevicePage /> },
];
