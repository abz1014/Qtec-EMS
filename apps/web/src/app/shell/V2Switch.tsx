import type { ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { isV2Path } from '../uiFlags';

/**
 * Picks the legacy (v1) or the redesign (v2) element of a route by the active tab flag / `?ui=` override.
 * Wrap a legacy static route that also has a mockup page: static paths win over the v2 dynamic ones, so
 * without this switch the old screen would always render. `v2When` narrows the v2 side to some paths.
 */
export function V2Switch({
  v1,
  v2,
  v2When,
}: {
  v1: ReactNode;
  v2: ReactNode;
  v2When?: (pathname: string) => boolean;
}) {
  const { pathname, search } = useLocation();
  const useV2 = isV2Path(pathname, search) && (v2When ? v2When(pathname) : true);
  return <>{useV2 ? v2 : v1}</>;
}
