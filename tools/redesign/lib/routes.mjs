// Route map: mockup hash route -> app path, plus the per-route click path needed to reach the captured state.
// `id` matches the reference shots in demo-run/mockup-shots (NN-*.png). Extra routes have an `x-` id and no reference shot.
// `app` is a path on the real app (history routing, same paths as the mockup per deviation row 15).
// `maskCap` raises the max masked share of the page (default 40 %) for chart-dominant dashboards; measured from the mockup.
// `noLibrary` marks tabs without a library panel (setup), so `library` is not a required element there.
// `steps` are applied in BOTH the mockup and the app after load, in order.

const HR = 3600_000;
// Alarm trend window (shot 22): site-voltage over 13:36 +/- 1 h. Mockup times are Pakistan wall-clock stored as UTC ms.
const ALARM_FROM = Date.UTC(2026, 11, 3, 12, 36);
const ALARM_TO = ALARM_FROM + 2 * HR;

export const COLLAPSE_LIBRARY = { click: 'button[aria-label="Collapse library panel"]' };

/** @type {{id:string,name:string,mockup:string,app:string,ref?:string,steps?:{click:string}[],maskCap?:number,noLibrary?:boolean}[]} */
export const ROUTES = [
  { id: '01', name: 'plant-summary', maskCap: 50, mockup: '#/dashboards/plant-energy/summary', app: '/dashboards/plant-energy/summary', ref: '01-plant-summary.png' },
  { id: '02', name: 'energy-annual', maskCap: 75, mockup: '#/dashboards/plant-energy/annual', app: '/dashboards/plant-energy/annual', ref: '02-energy-annual.png' },
  { id: '03', name: 'energy-last30', maskCap: 75, mockup: '#/dashboards/plant-energy/last30', app: '/dashboards/plant-energy/last30', ref: '03-energy-last30.png' },
  { id: '04', name: 'energy-cost', maskCap: 75, mockup: '#/dashboards/plant-energy/cost', app: '/dashboards/plant-energy/cost', ref: '04-energy-cost.png' },
  { id: '05', name: 'consumption-ranking', maskCap: 75, mockup: '#/dashboards/plant-energy/ranking', app: '/dashboards/plant-energy/ranking', ref: '05-consumption-ranking.png' },
  { id: '06', name: 'heat-maps', maskCap: 75, mockup: '#/dashboards/plant-energy/heatmaps', app: '/dashboards/plant-energy/heatmaps', ref: '06-heat-maps.png' },
  { id: '07', name: 'sankey', maskCap: 75, mockup: '#/dashboards/plant-energy/sankey', app: '/dashboards/plant-energy/sankey', ref: '07-sankey.png' },
  { id: '08', name: 'status-table', mockup: '#/dashboards/plant-energy/status', app: '/dashboards/plant-energy/status', ref: '08-status-table.png' },
  { id: '09', name: 'ops-live-load', maskCap: 50, mockup: '#/dashboards/operations/live', app: '/dashboards/operations/live', ref: '09-ops-live-load.png' },
  { id: '10', name: 'ops-power-quality', maskCap: 60, mockup: '#/dashboards/operations/pq', app: '/dashboards/operations/pq', ref: '10-ops-power-quality.png' },
  { id: '11', name: 'one-line-diagram', mockup: '#/diagrams/one-line', app: '/diagrams/one-line', ref: '11-one-line-diagram.png' },
  { id: '12', name: 'communications', mockup: '#/diagrams/comms', app: '/diagrams/comms', ref: '12-communications.png' },
  { id: '13', name: 'meter-list', mockup: '#/diagrams/meter-list', app: '/diagrams/meter-list', ref: '13-meter-list.png' },
  { id: '14', name: 'device-page', mockup: '#/diagrams/device/m02', app: '/diagrams/device/m02', ref: '14-device-page.png' },
  { id: '15', name: 'trends-site-load', maskCap: 75, mockup: '#/trends/site-load', app: '/trends/site-load', ref: '15-trends-site-load.png' },
  { id: '16', name: 'trend-builder', maskCap: 70, mockup: '#/trends/new', app: '/trends/new', ref: '16-trend-builder.png' },
  { id: '17', name: 'alarms-active', mockup: '#/alarms/active', app: '/alarms/active', ref: '17-alarms-active.png' },
  { id: '18', name: 'report-energy-usage', mockup: '#/reports/energy-usage', app: '/reports/energy-usage', ref: '18-report-energy-usage.png', steps: [{ click: 'button:has-text("Generate report")' }] },
  { id: '19', name: 'whats-new', mockup: '#/whats-new', app: '/whats-new', ref: '19-whats-new.png' },
  { id: '20', name: 'setup', noLibrary: true, mockup: '#/setup', app: '/setup', ref: '20-setup.png' },
  { id: '21', name: 'library-collapsed', maskCap: 60, mockup: '#/dashboards/plant-energy/summary', app: '/dashboards/plant-energy/summary', ref: '21-library-collapsed.png', steps: [COLLAPSE_LIBRARY] },
  { id: '22', name: 'alarm-trend-window', maskCap: 75, mockup: `#/trends/site-voltage?from=${ALARM_FROM}&to=${ALARM_TO}`, app: `/trends/site-voltage?from=${ALARM_FROM}&to=${ALARM_TO}`, ref: '22-alarm-trend-window.png' },
  // Route captures named in the plan (no NN reference shot)
  { id: 'x-balance', name: 'ops-balance', mockup: '#/dashboards/operations/balance', app: '/dashboards/operations/balance' },
  { id: 'x-health', name: 'ops-health', mockup: '#/dashboards/operations/health', app: '/dashboards/operations/health' },
  { id: 'x-copy-summary', name: 'my-copy-summary', maskCap: 50, mockup: '#/dashboards/my/copy-summary', app: '/dashboards/my/copy-summary' },
  { id: 'x-unacked', name: 'alarms-unacked', mockup: '#/alarms/unacked', app: '/alarms/unacked' },
  { id: 'x-history', name: 'alarms-history', mockup: '#/alarms/history', app: '/alarms/history' },
  { id: 'x-priority', name: 'alarms-priority', mockup: '#/alarms/priority', app: '/alarms/priority' },
  { id: 'x-saved-reports', name: 'saved-reports', mockup: '#/saved-reports', app: '/saved-reports' },
  { id: 'x-events', name: 'alarms-events', mockup: '#/alarms/events', app: '/alarms/events' },
];

export const SIZES = [
  { width: 1920, height: 1080 },
  { width: 1366, height: 768 },
];

/**
 * Elements whose boxes are compared. `sel` is a CSS selector evaluated in BOTH pages; the app may satisfy it by using the
 * mockup's class names or by adding a data-fidelity="<name>" attribute (either matches). Elements are paired by document order.
 */
export const BOX_SPECS = [
  { name: 'topbar', sel: '#topbar' },
  { name: 'tabs', sel: '#topbar .tab' },
  { name: 'library', sel: '#library' },
  { name: 'content', sel: '#content' },
  { name: 'grid-cell', sel: '.ems-cell' },
  { name: 'gadget', sel: '.gadget' },
  { name: 'gadget-header', sel: '.g-head' },
  { name: 'gadget-title', sel: '.g-title' },
  { name: 'period-control', sel: '.g-select' },
];

/** Charts are masked in the "masked" pixel pass (<= 3 %). */
export const CHART_MASK_SEL = 'canvas, [data-fidelity="chart"]';
/** Always masked: values that legitimately move between runs (the header clock). */
export const VOLATILE_MASK_SEL = '.tb-clock, [data-fidelity="clock"]';

/** Selector for a spec in the app: the mockup selector or the data-fidelity attribute. */
export function appSelector(spec) {
  return `${spec.sel}, [data-fidelity="${spec.name}"]`;
}

export function parseSize(s) {
  const m = /^(\d+)x(\d+)$/.exec(s);
  if (!m) throw new Error(`bad size "${s}", expected WIDTHxHEIGHT`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

export function selectRoutes(ids) {
  if (!ids || ids.length === 0) return ROUTES;
  const picked = ROUTES.filter((r) => ids.includes(r.id) || ids.includes(r.name));
  const missing = ids.filter((i) => !picked.some((r) => r.id === i || r.name === i));
  if (missing.length) throw new Error(`unknown route id(s): ${missing.join(', ')}`);
  return picked;
}

/** Full URL of a route on the app (history routing) or on the mockup (hash routing). */
export function routeUrl(route, base, kind, appQuery = '') {
  const b = base.replace(/\/$/, '');
  if (kind === 'mockup') return `${b}/index.html${route.mockup}`;
  if (!appQuery) return `${b}${route.app}`;
  return route.app.includes('?') ? `${b}${route.app}&${appQuery}` : `${b}${route.app}?${appQuery}`;
}
