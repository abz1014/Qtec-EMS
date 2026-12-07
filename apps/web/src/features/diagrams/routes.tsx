import { Navigate, type RouteObject } from 'react-router-dom';
import { V2Switch } from '@/app/shell/V2Switch';
import { ToV2Device } from '@/app/shell/V2Redirects';
import { lazyPage } from '@/shared/lazy';

const DiagramsLanding = lazyPage(() => import('./landing/DiagramsLanding'), 'DiagramsLanding', [
  '/diagrams',
]);
const DevicePage = lazyPage(() => import('./device/DevicePage'), 'DevicePage');

/** Diagrams activity: landing and the device page. The redesign opens the one-line diagram instead of the landing. */
export const diagramsRoutes: RouteObject[] = [
  {
    path: '/diagrams',
    element: (
      <V2Switch v1={<DiagramsLanding />} v2={<Navigate to="/diagrams/one-line" replace />} />
    ),
  },
  { path: '/diagrams/devices/:id', element: <V2Switch v1={<DevicePage />} v2={<ToV2Device />} /> },
];
