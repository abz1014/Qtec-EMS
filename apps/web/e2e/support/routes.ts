/** /diagrams has no page of its own: it redirects to the first device (covered by redirects.spec.ts).
 * Routes exercised by the e2e and QA suites. Device ids come from the mock engine (src/shared/api/mock/engine.ts). */
export interface AppRoute {
  name: string;
  path: string;
  /** Text of the page's level-1 heading. */
  heading: string | RegExp;
}

export const ROUTES: AppRoute[] = [
  { name: 'dashboards', path: '/dashboards', heading: 'Plant Summary' },
  { name: 'device-online', path: '/diagrams/devices/mtr-10', heading: 'Main Incomer' },
  { name: 'device-offline', path: '/diagrams/devices/mtr-13', heading: 'Workshop' },
  { name: 'trends-energy', path: '/trends/energy', heading: 'Energy' },
  { name: 'alarms-events', path: '/alarms/events', heading: 'Events' },
  { name: 'reports', path: '/reports', heading: 'Reports' },
  { name: 'saved-reports', path: '/saved-reports', heading: 'Saved Reports' },
  { name: 'setup-hierarchy', path: '/setup/hierarchy', heading: 'Hierarchy' },
  { name: 'setup-settings', path: '/setup/settings', heading: 'Site settings' },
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
