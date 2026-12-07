import { Navigate, useLocation, useParams } from 'react-router-dom';
import { isV2Tab } from '../uiFlags';
import { V2_HOME, v2DashboardPath, v2DevicePath, withQuery } from '../legacyLinks';

/** v2 sides of the legacy redirect pairs (see `legacyLinks.ts`): one `Navigate replace` hop, query kept. */

/** `/meters/:id` and `/diagrams/devices/:id` -> `/diagrams/device/:id` with the legacy `tab` mapped. */
export function ToV2Device() {
  const { id = '' } = useParams();
  const { search } = useLocation();
  return <Navigate to={v2DevicePath(id, search)} replace />;
}

/** `/dashboards/*` -> Plant Summary, or the user's dashboard when the splat names one. */
export function ToV2Dashboard() {
  const { '*': splat = '' } = useParams();
  return <Navigate to={v2DashboardPath(splat)} replace />;
}

/** A fixed v2 path that receives the legacy query unchanged. */
export function ToV2WithQuery({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={withQuery(to, search)} replace />;
}

/**
 * `/` and unknown paths belong to no tab, so they follow the Dashboards flag: the v2 Plant Summary when the
 * Dashboards tab is on the redesign, otherwise the legacy `/dashboards`.
 */
export function HomeRedirect() {
  const { search } = useLocation();
  return <Navigate to={isV2Tab('dashboards', search) ? V2_HOME : '/dashboards'} replace />;
}
