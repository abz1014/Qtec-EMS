import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { PeriodCutBoundary } from '@/shared/api/PeriodCutBoundary';
import { useLiveConnection } from '@/shared/live/useLive';
import { useAuth } from './AuthProvider';
import { loginUrl } from './returnTo';

/** Opens the live stream only while signed in (it would just 401-loop on the login page). */
function LiveBoot() {
  useLiveConnection();
  return null;
}

/** Layout route: signed-out visitors go to /login?returnTo=<where they were heading>. */
export function RequireAuth() {
  const { status, signedOut } = useAuth();
  const loc = useLocation();
  if (status === 'loading')
    return (
      <div role="status" className="grid h-full place-items-center text-sm text-muted">
        Loading
      </div>
    );
  if (status === 'unauthenticated' && signedOut) return <Navigate to="/login" replace />;
  if (status === 'unauthenticated')
    return <Navigate to={loginUrl(`${loc.pathname}${loc.search}${loc.hash}`)} replace />;
  return (
    <>
      <LiveBoot />
      <PeriodCutBoundary>
        <Outlet />
      </PeriodCutBoundary>
    </>
  );
}
