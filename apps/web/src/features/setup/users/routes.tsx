import type { RouteObject } from 'react-router-dom';
import { RequireRole } from '@/app/auth';
import { UsersPage } from './UsersPage';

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
