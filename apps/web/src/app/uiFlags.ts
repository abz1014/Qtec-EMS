/**
 * Per-tab switch between the legacy screens (v1) and the redesign (v2). Owned by the scaffold task.
 * A tab flips to true in its cutover PR; the flags and this file go away in the last wave.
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
  dashboards: false,
  diagrams: false,
  trends: false,
  alarms: false,
  reports: false,
  'saved-reports': false,
  setup: false,
};

const KEY = 'qtech-ui';
export type UiOverride = 'v1' | 'v2' | null;

/** The active `?ui=` override. A value in the current URL wins and is remembered for the session. */
export function uiOverride(search: string = globalThis.location?.search ?? ''): UiOverride {
  try {
    const q = new URLSearchParams(search).get('ui');
    if (q === 'v1' || q === 'v2') {
      sessionStorage.setItem(KEY, q);
      return q;
    }
    if (q === 'reset') {
      sessionStorage.removeItem(KEY);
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
  // What's New has no legacy screen, so it always lives in the redesign shell.
  if (tab === 'whats-new') return true;
  const o = uiOverride(search);
  if (o) return o === 'v2';
  return UI_V2[tab];
}

/** True when the page at this path renders in the new shell. */
export function isV2Path(pathname: string, search?: string): boolean {
  return isV2Tab(tabOfPath(pathname), search);
}
