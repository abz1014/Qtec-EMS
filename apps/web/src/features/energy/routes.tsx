import type { RouteObject } from 'react-router-dom';
import { EnergyPage } from './EnergyPage';

export const energyRoutes: RouteObject[] = [{ path: '/trends/energy', element: <EnergyPage /> }];
