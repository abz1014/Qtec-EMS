import type { RouteObject } from 'react-router-dom';
import { RequireRole } from '@/app/auth';
import { lazyPage } from '@/shared/lazy';

const UsersPage = lazyPage(() => import('./UsersPage'), 'UsersPage', ['/setup']);

export const usersRoutes: RouteObject[] = [
  {
    path: '/setup/users',
    element: (
      <RequireRole permission="users.manage">
        <UsersPage />
      </RequireRole>
    ),
  },
];
