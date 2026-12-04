/**
 * Fixture mode: the mock API answers from the mockup's demo data (`fixtures/mockup/`) instead of the
 * simulated engine. On only when the build is a mock build (`VITE_MOCK === '1'`) and `?fixture=mockup`
 * was given; remembered for the browser tab (sessionStorage `ems.fixture`) so client-side navigation and
 * the redirect from `/` keep it. `?fixture=off` clears it.
 */
const KEY = 'ems.fixture';

export function isFixtureMode(
  search: string = globalThis.location?.search ?? '',
  mock: boolean = import.meta.env.VITE_MOCK === '1',
): boolean {
  if (!mock) return false;
  try {
    const q = new URLSearchParams(search).get('fixture');
    if (q === 'mockup') {
      sessionStorage.setItem(KEY, 'mockup');
      return true;
    }
    if (q === 'off') {
      sessionStorage.removeItem(KEY);
      return false;
    }
    return sessionStorage.getItem(KEY) === 'mockup';
  } catch {
    return false;
  }
}
