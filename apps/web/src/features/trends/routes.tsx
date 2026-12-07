import { lazy, Suspense } from 'react';
import { Outlet, type RouteObject } from 'react-router-dom';
import { V2Switch } from '@/app/shell/V2Switch';
import { ToV2WithQuery } from '@/app/shell/V2Redirects';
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
    element: <V2Switch v1={<TrendsLayout />} v2={<Outlet />} />,
    children: [
      ...energyRoutes,
      {
        path: '/trends/power',
        element: (
          <V2Switch
            v1={
              <Suspense fallback={<Skeleton height={320} />}>
                <PowerTrendsPage />
              </Suspense>
            }
            v2={<ToV2WithQuery to="/trends/new" />}
          />
        ),
      },
    ],
  },
];
