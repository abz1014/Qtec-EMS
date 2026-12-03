import { lazy, Suspense } from 'react';
import type { RouteObject } from 'react-router-dom';
import { Skeleton } from '@/design';
import { energyRoutes } from '@/features/energy/routes';
import { TrendsLayout } from './TrendsLayout';

// Loaded on demand: keeps the entry chunk under its size budget.
const PowerTrendsPage = lazy(() =>
  import('./PowerTrendsPage').then((m) => ({ default: m.PowerTrendsPage })),
);

/** Trends activity: Energy and Power & quantities share one layout and sub-navigation. */
export const trendsRoutes: RouteObject[] = [
  {
    element: <TrendsLayout />,
    children: [
      ...energyRoutes,
      {
        path: '/trends/power',
        element: (
          <Suspense fallback={<Skeleton height={320} />}>
            <PowerTrendsPage />
          </Suspense>
        ),
      },
    ],
  },
];
