/**
 * Per-tab switch between the legacy screens (v1) and the redesign (v2). Owned by the scaffold task.
 * Every tab is true since the Wave 3 cutover (X3.1b); the flags and this file go away in Wave 4.
 * Rollback: set a tab back to false (see docs/redesign/cutover.md).
 *
 * `?ui=v2` / `?ui=v1` on any URL overrides every tab for this browser tab (kept in sessionStorage
 * so client-side navigation keeps it), which lets QA compare both. `?ui=reset` clears the override.
 */
export type UiTab =
  | 'whats-new'
  | 'dashboards'
  | 'diagrams'
  | 'trends'
  | 'alarms'
  | 'reports'
  | 'saved-reports'
  | 'setup';

export const UI_V2: Record<UiTab, boolean> = {
  'whats-new': true,
  dashboards: true,
  diagrams: true,
  trends: true,
  alarms: true,
  reports: true,
  'saved-reports': true,
  setup: true,
};

const KEY = 'qtech-ui';

/** Last page visited per tab, so a tab click returns to where you were (mockup `router.lastFor`). */
const lastPath = new Map<UiTab, string>();
export function rememberTabPath(tab: UiTab, path: string) {
  // Never remember the ?ui= override itself: replaying it would undo a later reset.
  const [pathname, qs = ''] = path.split('?');
  const q = new URLSearchParams(qs);
  q.delete('ui');
  const rest = q.toString();
  lastPath.set(tab, rest ? `${pathname}?${rest}` : pathname!);
}
export const clearTabMemory = () => lastPath.clear();
/** The remembered page for a tab, unless the flags no longer allow it (the redesign was switched off). */
export function rememberedTabPath(tab: UiTab, search?: string): string | null {
  const p = lastPath.get(tab);
  if (!p) return null;
  const pathname = p.split('?')[0]!;
  return isV2Path(pathname, search) || !isRedesignOnlyPath(pathname) ? p : null;
}
// Paths that only exist in the redesign (no legacy screen of the same name).
const isRedesignOnlyPath = (pathname: string) =>
  /^\/(whats-new|dashboards\/[^/]+\/[^/]+|diagrams\/(device|one-line|comms|meter-list)|trends\/(?!energy$|power$)[^/]+|alarms\/(?!active$|history$|events$)[^/]+|reports\/(?!energy-usage$)[^/]+)/.test(
    pathname,
  );
export type UiOverride = 'v1' | 'v2' | null;

/** The active `?ui=` override. A value in the current URL wins and is remembered for the session. */
export function uiOverride(search: string = globalThis.location?.search ?? ''): UiOverride {
  try {
    const q = new URLSearchParams(search).get('ui');
    if (q === 'v1' || q === 'v2') {
      sessionStorage.setItem(KEY, q);
      if (q === 'v1') clearTabMemory();
      return q;
    }
    if (q === 'reset') {
      sessionStorage.removeItem(KEY);
      clearTabMemory();
      return null;
    }
    const s = sessionStorage.getItem(KEY);
    return s === 'v1' || s === 'v2' ? s : null;
  } catch {
    return null;
  }
}

/** Which activity (top tab) a path belongs to; null for pages outside the tabs (login, 404). */
export function tabOfPath(pathname: string): UiTab | null {
  const first = pathname.split('/').filter(Boolean)[0];
  switch (first) {
    case 'whats-new':
    case 'dashboards':
    case 'diagrams':
    case 'trends':
    case 'alarms':
    case 'reports':
    case 'saved-reports':
    case 'setup':
      return first;
    case '__fidelity': // dev-only fidelity pages render in the Dashboards activity
      return 'dashboards';
    case 'meters':
      return 'diagrams';
    case 'energy':
      return 'trends';
    case 'events':
      return 'alarms';
    case 'account':
      return 'setup';
    default:
      return null;
  }
}

export function isV2Tab(tab: UiTab | null, search?: string): boolean {
  if (!tab) return false;
  // What's New and Reports have no legacy screen, so they always live in the redesign shell.
  if (tab === 'whats-new' || tab === 'reports') return true;
  const o = uiOverride(search);
  if (o) return o === 'v2';
  return UI_V2[tab];
}

/** True when the page at this path renders in the new shell. */
export function isV2Path(pathname: string, search?: string): boolean {
  return isV2Tab(tabOfPath(pathname), search);
}
