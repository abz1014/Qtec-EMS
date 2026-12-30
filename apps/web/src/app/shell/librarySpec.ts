import type { UiTab } from '../uiFlags';

/**
 * Left-panel content per tab, ported from the mockup (js/core/library.js). The mockup lists are the
 * default; each tab's page task replaces its spec with real items when that tab cuts over (C3).
 */
export interface LibItem {
  id: string;
  name: string;
  badge?: string;
  /** Rows without a "n - " prefix (the "+ New trend" row). */
  noNumber?: boolean;
  /** Ships with the app: read-only (Copy only). Static spec items are system items. */
  system?: boolean;
  /** Stored library item id (`/library`), set on user items and on system items served by the API. */
  apiId?: string;
  /** Scope of a stored item; a shared one needs `library.write.shared` to change. */
  scope?: 'private' | 'shared';
  /** Stored revision, sent as If-Match on rename and delete. */
  revision?: number;
  /** Stored dashboards: who made it, and the folder it is shown in ('' for "My Dashboards"). */
  ownerId?: string | null;
  folder?: string;
}
export interface LibFolder {
  id: string;
  /** URL segment of the folder's items where it is not `id` (the user's own folders open under "my"). */
  path?: string;
  name: string;
  items: LibItem[];
}
export interface LibrarySpec {
  tab: UiTab;
  title: string;
  /** Flat libraries are one folder listed directly (everything except dashboards). */
  flat: boolean;
  folders: LibFolder[];
}

const it = (id: string, name: string, badge?: string, noNumber?: boolean): LibItem => ({
  id,
  name,
  ...(badge ? { badge } : {}),
  ...(noNumber ? { noNumber } : {}),
});
const flat = (tab: UiTab, title: string, name: string, items: LibItem[]): LibrarySpec => ({
  tab,
  title,
  flat: true,
  folders: [{ id: 'all', name, items }],
});

/** Folder id of the user's own dashboards in the dashboards library. */
export const MY_FOLDER = 'my';

export const LIBRARY_SPECS: Partial<Record<UiTab, LibrarySpec>> = {
  dashboards: {
    tab: 'dashboards',
    title: 'Dashboard Library',
    flat: false,
    folders: [
      {
        id: 'plant-energy',
        name: '1 - Plant Energy',
        items: [
          it('summary', 'Plant Summary'),
          it('annual', 'Energy - Annual'),
          it('last30', 'Energy - Last 30 Days'),
          it('cost', 'Energy - Cost Comparison'),
          it('ranking', 'Plant - Consumption Ranking'),
          it('heatmaps', 'Plant - Heat Maps'),
          it('sankey', 'Plant - Sankey Diagram'),
          it('status', 'Plant - Status Table'),
        ],
      },
      {
        id: 'operations',
        name: '2 - Operations',
        items: [
          it('live', 'Live Load & Demand'),
          it('pq', 'Power Quality Overview'),
          it('balance', 'Energy Balance & Losses'),
          it('health', 'Data Health & Events'),
        ],
      },
      {
        id: 'my',
        name: '3 - My Dashboards',
        items: [it('copy-summary', 'Copy of Plant Summary')],
      },
    ],
  },
  diagrams: flat('diagrams', 'Diagram Library', 'Diagrams', [
    it('one-line', 'One-line Diagram'),
    it('comms', 'Communications'),
    it('meter-list', 'Meter List'),
  ]),
  trends: flat('trends', 'Trend Library', 'Trends', [
    it('site-load', 'Site Load'),
    it('site-voltage', 'Site Voltages L-N'),
    it('current-phase', 'Current per Phase'),
    it('pf-reactive', 'PF & Reactive'),
    it('demand-mdi', 'Demand vs MDI'),
    it('energy-meter', 'Energy by Meter'),
    it('new', '+ New trend', undefined, true),
  ]),
  alarms: flat('alarms', 'Alarm Library', 'Alarms', [
    it('active', 'Active'),
    it('unacked', 'Unacknowledged'),
    it('history', 'History'),
    it('priority', 'By Priority'),
    it('events', 'System Events'),
    it('incidents', 'Incidents'),
  ]),
  reports: flat('reports', 'Report Library', 'Reports', [
    it('energy-usage', 'Energy Usage'),
    it('demand-mdi', 'Demand / MDI'),
    it('power-factor', 'Power Factor'),
    it('data-health', 'Data Health'),
    it('alarm-summary', 'Alarm Summary'),
    it('co2', 'CO2'),
  ]),
  'saved-reports': flat('saved-reports', 'Saved Reports', 'Saved Reports', [
    it('run-001', 'Energy Usage - 01 Dec 2026'),
    it('run-002', 'Energy Usage - November 2026'),
    it('run-003', 'Demand / MDI - November 2026'),
    it('run-004', 'Alarm Summary - Week 48'),
  ]),
  'whats-new': flat('whats-new', "What's New", "What's New", [
    it('r-0-3', 'Release 0.3 - Dashboards'),
    it('r-0-2', 'Release 0.2 - Alarms & trends'),
    it('r-0-1', 'Release 0.1 - Data collection'),
  ]),
};

/** Top-tab order and labels (mockup shell.js TABS). */
export const V2_TABS: { tab: UiTab; label: string; to: string; legacy: string }[] = [
  { tab: 'whats-new', label: "WHAT'S NEW", to: '/whats-new', legacy: '/whats-new' },
  {
    tab: 'dashboards',
    label: 'DASHBOARDS',
    to: '/dashboards/plant-energy/summary',
    legacy: '/dashboards',
  },
  { tab: 'diagrams', label: 'DIAGRAMS', to: '/diagrams/one-line', legacy: '/diagrams' },
  { tab: 'trends', label: 'TRENDS', to: '/trends/site-load', legacy: '/trends/energy' },
  { tab: 'alarms', label: 'ALARMS', to: '/alarms/active', legacy: '/alarms/active' },
  { tab: 'reports', label: 'REPORTS', to: '/reports/energy-usage', legacy: '/reports' },
  { tab: 'saved-reports', label: 'SAVED REPORTS', to: '/saved-reports', legacy: '/saved-reports' },
];

/**
 * Route ids that `parseV2Route` accepts although no library row exists for them yet (scaffold X3.S).
 * Empty since B2.3 added the Alarm library "Incidents" row (DEV-032).
 */
export const HIDDEN_ROUTE_IDS: Partial<Record<UiTab, readonly string[]>> = {};

const ROUTE_ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const validRouteId = (id: string | undefined): id is string =>
  !!id && id !== '.' && id !== '..' && ROUTE_ID_RE.test(id);

export interface V2Route {
  tab: UiTab;
  folder: string | null;
  item: string | null;
  /** Mockup view id: `<folder>/<item>`, `<id>`, `device`, or `index`. */
  id: string;
  meterId: string | null;
}

/**
 * Parses a real path against the mockup's hash routes (js/core/router.js). Returns null for paths that
 * are not mockup routes (legacy screens such as /dashboards or /trends/energy), which render without
 * the library panel.
 */
export function parseV2Route(pathname: string): V2Route | null {
  let parts: string[];
  try {
    parts = pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return null; // malformed percent-encoding (URIError)
  }
  // Dev-only fidelity pages (/__fidelity/<id>, mock builds) render in the Dashboards activity with its library.
  if (parts[0] === '__fidelity')
    return { tab: 'dashboards', folder: null, item: null, id: '__fidelity', meterId: null };
  const tab = parts[0] as UiTab | undefined;
  if (!tab) return null;
  const spec = LIBRARY_SPECS[tab];
  if (tab === 'setup') return { tab, folder: null, item: 'index', id: 'index', meterId: null };
  if (!spec) return null;
  if (tab === 'dashboards') {
    const [, folder, item] = parts;
    if (parts.length !== 3 || !folder || !item) return null;
    const f = spec.folders.find((x) => x.id === folder);
    // The "My Dashboards" folder holds stored items with open-ended ids.
    if (!f || (folder !== MY_FOLDER && !f.items.some((x) => x.id === item))) return null;
    return { tab, folder, item, id: `${folder}/${item}`, meterId: null };
  }
  if (tab === 'diagrams' && parts[1] === 'device') {
    return parts.length === 3
      ? { tab, folder: null, item: 'device', id: 'device', meterId: parts[2] ?? null }
      : null;
  }
  // Stored documents with open-ended ids: incident detail, saved alarm views, saved trends.
  const stored =
    tab === 'alarms' && parts[1] === 'incidents' && parts.length === 3
      ? 'incidents'
      : tab === 'alarms' && parts[1] === 'views' && parts.length === 3
        ? 'views'
        : tab === 'trends' && parts[1] === 'my' && parts.length === 3
          ? 'my'
          : null;
  if (stored) {
    const item = parts[2];
    return validRouteId(item)
      ? { tab, folder: stored, item, id: `${stored}/${item}`, meterId: null }
      : null;
  }
  if (parts.length === 1) {
    return tab === 'saved-reports' || tab === 'whats-new'
      ? { tab, folder: null, item: 'index', id: 'index', meterId: null }
      : null;
  }
  if (parts.length !== 2) return null;
  const id = parts[1]!;
  const known =
    spec.folders[0]!.items.some((x) => x.id === id) || !!HIDDEN_ROUTE_IDS[tab]?.includes(id);
  // Saved reports and release notes carry open-ended ids.
  if (!known && tab !== 'saved-reports' && tab !== 'whats-new') return null;
  return { tab, folder: null, item: id, id, meterId: null };
}

/** Display name for a parsed route (library item name, else the tab title). */
export function titleOfRoute(r: V2Route): string {
  const spec = LIBRARY_SPECS[r.tab];
  // Until the real names come from the library sources (B2.3, B2.5b, B3.4).
  if (r.tab === 'alarms' && r.id === 'incidents') return 'Incidents';
  if (r.tab === 'alarms' && r.folder === 'incidents') return 'Incident';
  if (r.tab === 'alarms' && r.folder === 'views') return 'Alarm view';
  if (r.tab === 'trends' && r.folder === 'my') return 'Saved trend';
  if (r.tab === 'diagrams' && r.id === 'device') return `Meter ${r.meterId ?? ''}`.trim();
  const folders = spec?.folders.filter((f) => !r.folder || f.id === r.folder) ?? [];
  const found = folders.flatMap((f) => f.items).find((x) => x.id === r.item);
  if (found) return found.name;
  if (r.tab === 'setup') return 'Setup';
  return spec?.title ?? r.tab;
}

/**
 * Backdrop of the shell body (`#body[data-bg]`, mockup `ctx.bg`): the Consumption Ranking dashboard (page 05) is
 * drawn on the night plant, other redesign pages on the sky, legacy pages on plain. The shell alone sets it.
 */
export function bodyBackground(route: V2Route | null): 'sky' | 'plain' | 'night' {
  if (!route) return 'plain';
  return route.tab === 'dashboards' && route.folder === 'plant-energy' && route.item === 'ranking'
    ? 'night'
    : 'sky';
}
