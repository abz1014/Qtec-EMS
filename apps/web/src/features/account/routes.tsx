import type { RouteObject } from 'react-router-dom';
import { lazyPage } from '@/shared/lazy';

const AccountPage = lazyPage(() => import('./AccountPage'), 'AccountPage', ['/account']);

export const accountRoutes: RouteObject[] = [{ path: '/account', element: <AccountPage /> }];
