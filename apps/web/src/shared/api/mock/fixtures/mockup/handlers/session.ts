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
const ROLE_KEY = 'ems.mock.role';
/** Set while the stored role is the fixture's default, not a choice. Cleared with it. */
const FIXTURE_ROLE_KEY = 'ems.mock.role.fixture';

function defaultAdminRole(): void {
  // `?fixture=off` drops only the role the fixture itself defaulted (marked in FIXTURE_ROLE_KEY); a role the user chose
  // with `?mockRole=` stays, so leaving fixture mode restores the normal sign-in role without losing a deliberate choice.
  try {
    if (new URLSearchParams(location.search).get('fixture') === 'off') {
      if (sessionStorage.getItem(FIXTURE_ROLE_KEY) === '1') sessionStorage.removeItem(ROLE_KEY);
      sessionStorage.removeItem(FIXTURE_ROLE_KEY);
    }
  } catch {
    /* storage unavailable */
  }
  if (!isFixtureMode()) return;
  try {
    if (new URLSearchParams(location.search).get('mockRole')) {
      // A role the user chose: it is no longer the fixture's default, so `?fixture=off` must keep it.
      sessionStorage.removeItem(FIXTURE_ROLE_KEY);
      return;
    }
    if (sessionStorage.getItem(ROLE_KEY) === null) {
      sessionStorage.setItem(ROLE_KEY, 'admin');
      sessionStorage.setItem(FIXTURE_ROLE_KEY, '1');
    }
  } catch {
    /* storage unavailable: the auth handler's default role applies */
  }
}
defaultAdminRole();

/** Passes every request on (auth answers `/auth/*` first). */
export const sessionHandler: MockHandler = () => undefined;
