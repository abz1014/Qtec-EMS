import { lazy, Suspense } from 'react';
import type { RouteObject } from 'react-router-dom';
import { Skeleton } from '@/design';

// Loaded on demand: keeps the entry chunk under its size budget.
const EnergyPage = lazy(() => import('./EnergyPage').then((m) => ({ default: m.EnergyPage })));

export const energyRoutes: RouteObject[] = [
  {
    path: '/trends/energy',
    element: (
      <Suspense fallback={<Skeleton height={320} />}>
        <EnergyPage />
      </Suspense>
    ),
  },
];
