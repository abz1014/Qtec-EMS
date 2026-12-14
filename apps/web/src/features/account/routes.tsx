import type { RouteObject } from 'react-router-dom';
import { V2Entry } from '@/app/shell/V2Entry';
import { V2Switch } from '@/app/shell/V2Switch';
import { lazyPage } from '@/shared/lazy';

const AccountPage = lazyPage(() => import('./AccountPage'), 'AccountPage', ['/account']);

export const accountRoutes: RouteObject[] = [
  { path: '/account', element: <V2Switch v1={<AccountPage />} v2={<V2Entry />} /> },
];
