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
  { name: 'setup-settings', path: '/setup/settings', heading: 'Site settings' },
  { name: 'setup-alarms', path: '/setup/alarms', heading: 'Alarm rules' },
  // Wave-2 setup pages: scaffold stubs until R1b (audit) and K2 (tariff, weather) replace them.
  { name: 'setup-audit', path: '/setup/audit', heading: 'Setup', minRole: 'admin' },
  { name: 'setup-tariff', path: '/setup/tariff', heading: 'Tariff' },
  { name: 'setup-weather', path: '/setup/weather', heading: 'Weather location' },
  { name: 'setup-users', path: '/setup/users', heading: 'Users', minRole: 'admin' },
  { name: 'account', path: '/account', heading: 'My account' },
  { name: 'login', path: '/login', heading: 'Sign in', signedOut: true },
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

export const THEMES = ['light', 'dark'] as const;
export type ThemeName = (typeof THEMES)[number];

export const VIEWPORTS = [
  { name: '1440x900', width: 1440, height: 900 },
  { name: '1366x768', width: 1366, height: 768 },
  { name: '390x844', width: 390, height: 844 },
] as const;

export const THEME_KEY = 'qtech-theme';
