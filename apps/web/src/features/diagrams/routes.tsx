import type { RouteObject } from 'react-router-dom';
import { DiagramsLanding } from './landing/DiagramsLanding';
import { DevicePage } from './device/DevicePage';

/** Diagrams activity: landing and the device page. */
export const diagramsRoutes: RouteObject[] = [
  { path: '/diagrams', element: <DiagramsLanding /> },
  { path: '/diagrams/devices/:id', element: <DevicePage /> },
];
