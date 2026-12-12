import type { RouteObject } from 'react-router-dom';
import { RequireRole } from '@/app/auth';
import { V2Entry } from '@/app/shell/V2Entry';
import { V2Switch } from '@/app/shell/V2Switch';
import { lazyPage } from '@/shared/lazy';

const UsersPage = lazyPage(() => import('./UsersPage'), 'UsersPage', ['/setup']);

export const usersRoutes: RouteObject[] = [
  {
    path: '/setup/users',
    element: (
      <RequireRole permission="users.manage">
        <V2Switch v1={<UsersPage />} v2={<V2Entry />} />
      </RequireRole>
    ),
  },
];
