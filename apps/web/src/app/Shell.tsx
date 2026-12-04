import { lazy, Suspense } from 'react';
import { useLocation } from 'react-router-dom';
import { RouteSkeleton } from '@/design';
import { ShellV2 } from './shell/ShellV2';
import { isV2Path } from './uiFlags';

// The legacy shell is being retired, so it stays out of the entry chunk (bundle budget, check:chunks).
const ShellV1 = lazy(() => import('./ShellV1').then((m) => ({ default: m.ShellV1 })));

/**
 * The app frame. Each activity (top tab) renders in the redesign shell when its `UI_V2` flag is on or
 * `?ui=v2` is set (see uiFlags.ts); otherwise in the legacy shell.
 */
export function Shell() {
  const { pathname, search } = useLocation();
  if (isV2Path(pathname, search)) return <ShellV2 />;
  return (
    <Suspense fallback={<RouteSkeleton />}>
      <ShellV1 />
    </Suspense>
  );
}
