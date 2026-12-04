import type { MockHandler } from '../../../handlers/types';
import { isFixtureMode } from '../../../fixtureMode';

/**
 * Fixture-mode session (owner: FX1). The sign-in itself stays with the shared auth handler (it answers first
 * and boots already signed in, no login step); fixture mode only picks the default role: admin, so every
 * menu and setup entry of the mockup is present. `?mockRole=` still wins and the choice is remembered for
 * the tab like the auth handler does (sessionStorage `ems.mock.role`).
 *
 * Evaluated once at module load, before `initMockAuth()` reads the stored role. Switching `?fixture=` needs
 * a page reload, like the rest of fixture mode.
 */
function defaultAdminRole(): void {
  if (!isFixtureMode()) return;
  try {
    if (new URLSearchParams(location.search).get('mockRole')) return;
    if (sessionStorage.getItem('ems.mock.role') === null)
      sessionStorage.setItem('ems.mock.role', 'admin');
  } catch {
    /* storage unavailable: the auth handler's default role applies */
  }
}
defaultAdminRole();

/** Passes every request on (auth answers `/auth/*` first). */
export const sessionHandler: MockHandler = () => undefined;
