import { useLocation } from 'react-router-dom';
import { ShellV1 } from './ShellV1';
import { ShellV2 } from './shell/ShellV2';
import { isV2Path } from './uiFlags';

/**
 * The app frame. Each activity (top tab) renders in the redesign shell when its `UI_V2` flag is on or
 * `?ui=v2` is set (see uiFlags.ts); otherwise in the legacy shell.
 */
export function Shell() {
  const { pathname, search } = useLocation();
  return isV2Path(pathname, search) ? <ShellV2 /> : <ShellV1 />;
}
