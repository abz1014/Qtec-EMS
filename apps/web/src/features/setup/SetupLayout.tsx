import { Suspense, type ReactNode } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '@/app/auth';
import { RouteSkeleton } from '@/design';
import { SETUP_NAV } from '@/app/nav';
import './setup.css';

/**
 * Sub-navigation shared by the Setup pages. Each page renders its own h1. Pages come from the router `Outlet`,
 * or from `children` when an entry (the v2 alarm-rules stub) renders the layout itself.
 */
export function SetupLayout({ children }: { children?: ReactNode } = {}) {
  const { can } = useAuth();
  return (
    <div>
      <nav aria-label="Setup" className="q-setup-nav mt-3">
        <NavLink to="/setup/hierarchy">Hierarchy</NavLink>
        <NavLink to="/setup/settings">Limits and targets</NavLink>
        <NavLink to="/setup/alarms">Alarm rules</NavLink>
        {can('users.manage') && <NavLink to="/setup/users">Users</NavLink>}
        {SETUP_NAV.filter((n) => can(n.permission)).map((n) => (
          <NavLink key={n.to} to={n.to}>
            {n.label}
          </NavLink>
        ))}
      </nav>
      <Suspense fallback={<RouteSkeleton />}>{children ?? <Outlet />}</Suspense>
    </div>
  );
}
