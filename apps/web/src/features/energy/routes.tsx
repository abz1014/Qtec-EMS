import type { RouteObject } from 'react-router-dom';
import { V2Switch } from '@/app/shell/V2Switch';
import { ToV2WithQuery } from '@/app/shell/V2Redirects';
import { lazyPage } from '@/shared/lazy';

const EnergyPage = lazyPage(() => import('./EnergyPage'), 'EnergyPage', ['/trends']);

export const energyRoutes: RouteObject[] = [
  {
    path: '/trends/energy',
    element: <V2Switch v1={<EnergyPage />} v2={<ToV2WithQuery to="/trends/energy-meter" />} />,
  },
];
