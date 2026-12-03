import type { RouteObject } from 'react-router-dom';
import { lazyPage } from '@/shared/lazy';

const DiagramsLanding = lazyPage(() => import('./landing/DiagramsLanding'), 'DiagramsLanding', [
  '/diagrams',
]);
const DevicePage = lazyPage(() => import('./device/DevicePage'), 'DevicePage');

/** Diagrams activity: landing and the device page. */
export const diagramsRoutes: RouteObject[] = [
  { path: '/diagrams', element: <DiagramsLanding /> },
  { path: '/diagrams/devices/:id', element: <DevicePage /> },
];
