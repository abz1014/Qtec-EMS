import type { RouteObject } from 'react-router-dom';
import { lazyPage } from '@/shared/lazy';

const EnergyPage = lazyPage(() => import('./EnergyPage'), 'EnergyPage', ['/trends']);

export const energyRoutes: RouteObject[] = [{ path: '/trends/energy', element: <EnergyPage /> }];
