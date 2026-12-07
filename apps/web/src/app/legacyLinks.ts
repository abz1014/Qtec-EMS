/**
 * Maps legacy (v1) URLs to their redesign (v2) targets. Pure functions, no React: used by the `V2Switch` redirect
 * pairs in `routes.tsx` and the feature route files, so an old bookmark lands on the v2 page in one hop.
 */

/** Same value as `PLANT_SUMMARY_ID` in features/dashboards/plantSummary.ts (a test keeps them equal). */
export const PLANT_SUMMARY_ID = 'plant-summary';
const PLANT_SUMMARY = '/dashboards/plant-energy/summary';

/** Legacy device tab -> v2 device tab. Anything not listed is dropped. */
const DEVICE_TABS: Record<string, string> = {
  pq: 'pq',
  energy: 'ed',
  logs: 'logs',
  setup: 'setup',
};

const stripQ = (search: string) => (search.startsWith('?') ? search.slice(1) : search);

/** `path` plus the incoming query, unchanged (X3.1c interprets the parameters on the v2 page). */
export function withQuery(path: string, search: string): string {
  const q = stripQ(search);
  return q ? `${path}?${q}` : path;
}

/** `/diagrams/device/<id>` with the legacy query: `tab` is mapped (unknown values dropped), the rest is kept. */
export function v2DevicePath(id: string, search: string): string {
  const params = new URLSearchParams(stripQ(search));
  const tab = params.get('tab');
  if (tab !== null) {
    const mapped = DEVICE_TABS[tab];
    if (mapped) params.set('tab', mapped);
    else params.delete('tab');
  }
  return withQuery(`/diagrams/device/${encodeURIComponent(id)}`, params.toString());
}

/**
 * v2 target of `/dashboards/<splat>`. '' is Plant Summary, `<id>` and `<id>/gadgets/<gid>` are the user's dashboard
 * `<id>` (v2 Maximize has no URL, so the gadget part is dropped); anything else is Plant Summary.
 */
export function v2DashboardPath(splat: string): string {
  const seg = splat.split('/').filter(Boolean);
  // The v1 Plant Summary is a system dashboard, not a stored one: it is Plant Summary in v2 too.
  if (seg[0] === PLANT_SUMMARY_ID) return PLANT_SUMMARY;
  if (seg.length === 1 || (seg.length === 3 && seg[1] === 'gadgets'))
    return `/dashboards/my/${encodeURIComponent(seg[0]!)}`;
  return PLANT_SUMMARY;
}

export const V2_HOME = PLANT_SUMMARY;
