/** Routes exercised by the e2e and QA suites. Device ids come from the mock engine (src/shared/api/mock/engine.ts). */
export interface AppRoute {
  name: string;
  path: string;
  /** Text of the page's level-1 heading. */
  heading: string | RegExp;
  /** Lowest role that can use the page; lower roles see the access-denied notice instead. */
  minRole?: Role;
  /** Loaded signed out (mock `?mockAuth=out`), once, whatever the role. */
  signedOut?: boolean;
}

export type Role = 'viewer' | 'operator' | 'engineer' | 'admin';
export const ROLES: readonly Role[] = ['viewer', 'operator', 'engineer', 'admin'];
export const ACCESS_DENIED_HEADING = 'You do not have access to this page';
export const roleAtLeast = (role: Role, min: Role) => ROLES.indexOf(role) >= ROLES.indexOf(min);

/** Legacy (v1) routes, for specs run with `test.use({ ui: 'v1' })`. The default mode is v2 since the cutover. */
export const ROUTES: AppRoute[] = [
  { name: 'dashboards', path: '/dashboards', heading: 'Plant Summary' },
  { name: 'diagrams-landing', path: '/diagrams', heading: 'Diagrams' },
  { name: 'device-online', path: '/diagrams/devices/mtr-10', heading: 'Main Incomer' },
  { name: 'device-pq', path: '/diagrams/devices/mtr-10?tab=pq', heading: 'Main Incomer' },
  { name: 'device-energy', path: '/diagrams/devices/mtr-10?tab=energy', heading: 'Main Incomer' },
  { name: 'device-logs', path: '/diagrams/devices/mtr-10?tab=logs', heading: 'Main Incomer' },
  { name: 'device-setup', path: '/diagrams/devices/mtr-10?tab=setup', heading: 'Main Incomer' },
  { name: 'device-offline', path: '/diagrams/devices/mtr-13', heading: 'Workshop' },
  { name: 'trends-energy', path: '/trends/energy', heading: 'Energy' },
  { name: 'trends-power', path: '/trends/power', heading: 'Power & quantities' },
  { name: 'alarms-active', path: '/alarms/active', heading: 'Active alarms' },
  { name: 'alarms-history', path: '/alarms/history', heading: 'Alarm history' },
  { name: 'alarms-events', path: '/alarms/events', heading: 'Events' },
  { name: 'reports', path: '/reports', heading: 'Reports' },
  { name: 'reports-energy-usage', path: '/reports/energy-usage', heading: 'Energy usage' },
  { name: 'saved-reports', path: '/saved-reports', heading: 'Saved Reports' },
  { name: 'setup-hierarchy', path: '/setup/hierarchy', heading: 'Hierarchy' },
  { name: 'setup-settings', path: '/setup/settings', heading: 'Limits and targets' },
  { name: 'setup-alarms', path: '/setup/alarms', heading: 'Alarm rules' },
  // Wave-2 setup pages (R1b audit, K2 tariff and weather).
  { name: 'setup-audit', path: '/setup/audit', heading: 'Audit log', minRole: 'admin' },
  { name: 'setup-tariff', path: '/setup/tariff', heading: 'Tariff' },
  { name: 'setup-weather', path: '/setup/weather', heading: 'Weather location' },
  { name: 'setup-users', path: '/setup/users', heading: 'Users', minRole: 'admin' },
  { name: 'account', path: '/account', heading: 'My account' },
  { name: 'login', path: '/login', heading: 'Sign in', signedOut: true },
];

/**
 * Redesign (v2) routes, the default mode since the cutover (specs still pin it with `test.use({ ui: 'v2' })`). Headings are the page `<h1>`, read from the
 * rendered pages (several are `sr-only`). Hierarchy, settings, users and account render in the v2 setup frame
 * (X4.5a); alarm rules keeps the legacy `SetupLayout` frame inside the v2 shell until X4.5b.
 */
/**
 * The two stored library items the QA routes open. Ids are fixed uuids (the API only stores uuid ids, so a readable
 * id cannot exist on the real-API run). The mock library fixture (mock/handlers/library.ts) and `qa:live`
 * (scripts/run-qa-live.mjs) both seed these ids with these names, so the headings match in both runs.
 */
export const QA_ALARM_VIEW = { id: '5eeda000-0000-4000-8000-00000000a001', name: 'QA alarm view' };
export const QA_TREND = { id: '5eed1000-0000-4000-8000-000000000001', name: 'QA saved trend' };

export const V2_ROUTES: AppRoute[] = [
  { name: 'whats-new', path: '/whats-new', heading: "What's New" },
  { name: 'plant-summary', path: '/dashboards/plant-energy/summary', heading: 'Plant Summary' },
  { name: 'one-line', path: '/diagrams/one-line', heading: 'One-line Diagram' },
  { name: 'device', path: '/diagrams/device/mtr-10', heading: 'Meter mtr-10' },
  { name: 'device-2', path: '/diagrams/device/mtr-11', heading: 'Meter mtr-11' },
  { name: 'comms', path: '/diagrams/comms', heading: 'Communications' },
  { name: 'site-load', path: '/trends/site-load', heading: 'Site Load' },
  { name: 'energy-by-meter', path: '/trends/energy-meter', heading: 'Energy by Meter' },
  { name: 'trend-builder', path: '/trends/new', heading: 'New trend' },
  { name: 'saved-trend', path: `/trends/my/${QA_TREND.id}`, heading: QA_TREND.name },
  { name: 'alarms-active', path: '/alarms/active', heading: 'Active' },
  { name: 'alarms-history', path: '/alarms/history', heading: 'History' },
  { name: 'alarms-events', path: '/alarms/events', heading: 'System Events' },
  { name: 'alarms-incidents', path: '/alarms/incidents', heading: 'Incidents' },
  { name: 'alarms-unacked', path: '/alarms/unacked', heading: 'Unacknowledged' },
  { name: 'alarms-priority', path: '/alarms/priority', heading: 'By Priority' },
  { name: 'alarm-view', path: `/alarms/views/${QA_ALARM_VIEW.id}`, heading: QA_ALARM_VIEW.name },
  { name: 'energy-usage', path: '/reports/energy-usage', heading: 'Energy Usage' },
  { name: 'saved-reports', path: '/saved-reports', heading: 'Saved Reports' },
  { name: 'setup-audit', path: '/setup/audit', heading: 'Audit log', minRole: 'admin' },
  { name: 'setup-tariff', path: '/setup/tariff', heading: 'Tariff' },
  { name: 'setup-weather', path: '/setup/weather', heading: 'Weather location' },
  { name: 'setup-security', path: '/setup/security', heading: 'Security', minRole: 'admin' },
  { name: 'setup-kpi-inputs', path: '/setup/kpi-inputs', heading: 'KPI inputs' },
  // Legacy content inside the v2 shell (no v2 page yet).
  { name: 'setup-hierarchy', path: '/setup/hierarchy', heading: 'Hierarchy' },
  { name: 'setup-settings', path: '/setup/settings', heading: 'Limits and targets' },
  { name: 'setup-alarms', path: '/setup/alarms', heading: 'Alarm rules' },
  { name: 'setup-users', path: '/setup/users', heading: 'Users', minRole: 'admin' },
  { name: 'account', path: '/account', heading: 'My account' },
];

export const NAV_LABELS = [
  'Dashboards',
  'Diagrams',
  'Trends',
  'Alarms',
  'Reports',
  'Saved Reports',
  'Setup',
] as const;

/** v2 top-tab labels, in order (`V2_TABS` in app/shell/librarySpec.ts). */
export const V2_NAV_LABELS = [
  "WHAT'S NEW",
  'DASHBOARDS',
  'DIAGRAMS',
  'TRENDS',
  'ALARMS',
  'REPORTS',
  'SAVED REPORTS',
] as const;

export const THEMES = ['light'] as const;
export type ThemeName = (typeof THEMES)[number];

export const VIEWPORTS = [
  { name: '1440x900', width: 1440, height: 900 },
  { name: '1366x768', width: 1366, height: 768 },
  { name: '390x844', width: 390, height: 844 },
] as const;

export const THEME_KEY = 'qtech-theme';
