import { Suspense } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { RouteSkeleton } from '@/design';
import '../setup/setup.css';

/** Sub-navigation of the Alarms activity: Active alarms, Alarm history and Events. */
export function AlarmsLayout() {
  return (
    <div>
      <nav aria-label="Alarms" className="q-setup-nav mt-3 mb-4">
        <NavLink to="/alarms/active">Active alarms</NavLink>
        <NavLink to="/alarms/history">Alarm history</NavLink>
        <NavLink to="/alarms/events">Events</NavLink>
      </nav>
      <Suspense fallback={<RouteSkeleton />}>
        <Outlet />
      </Suspense>
    </div>
  );
}
