import { Suspense } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '@/app/auth';
import { RouteSkeleton } from '@/design';
import './setup.css';

/** Sub-navigation shared by the Setup pages. Each page renders its own h1. */
export function SetupLayout() {
  const { can } = useAuth();
  return (
    <div>
      <nav aria-label="Setup" className="q-setup-nav mt-3">
        <NavLink to="/setup/hierarchy">Hierarchy</NavLink>
        <NavLink to="/setup/settings">Site settings</NavLink>
        <NavLink to="/setup/alarms">Alarm rules</NavLink>
        {can('users.manage') && <NavLink to="/setup/users">Users</NavLink>}
      </nav>
      <Suspense fallback={<RouteSkeleton />}>
        <Outlet />
      </Suspense>
    </div>
  );
}
