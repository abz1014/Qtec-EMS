import { NavLink, Outlet } from 'react-router-dom';
import '../setup/setup.css';

/** Sub-navigation of the Trends activity: Energy and Power & quantities. */
export function TrendsLayout() {
  return (
    <div>
      <nav aria-label="Trends" className="q-setup-nav mt-3 mb-4">
        <NavLink to="/trends/energy">Energy</NavLink>
        <NavLink to="/trends/power">Power &amp; quantities</NavLink>
      </nav>
      <Outlet />
    </div>
  );
}
