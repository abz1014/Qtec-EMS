import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { isV2Path } from '../uiFlags';
import { parseV2Route, titleOfRoute } from './librarySpec';
import { V2Entry } from './V2Entry';

/** Placeholder body for a redesign page that its tab's task has not built yet (mockup `EMS.placeholder`). */
export function V2Placeholder() {
  const { pathname } = useLocation();
  const route = parseV2Route(pathname);
  const title = route ? titleOfRoute(route) : 'Q-Tech EMS';
  return (
    <div className="placeholder">
      <h1 className="ph-title">{title}</h1>
      <p className="ph-sub">This page is being rebuilt in the new design.</p>
    </div>
  );
}

/**
 * Route element for a mockup path that has no legacy screen: shows the tab's v2 entry (`V2Entry`) while the tab is on
 * the redesign, otherwise what the path did before (`fallback`, default the dashboards redirect). `unknown` replaces `V2Entry`
 * for a redesign path that `parseV2Route` rejects.
 */
export function V2Only({ fallback, unknown }: { fallback?: ReactNode; unknown?: ReactNode }) {
  const { pathname, search } = useLocation();
  if (isV2Path(pathname, search)) {
    if (parseV2Route(pathname)) return <V2Entry />;
    // A path the redesign does not know (for example a mistyped dashboards item): send it somewhere real
    // instead of drawing the legacy screen inside the new shell.
    if (unknown) return <>{unknown}</>;
  }
  return <>{fallback ?? <Navigate to="/dashboards" replace />}</>;
}
