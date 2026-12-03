import { SiteSettingsUpdateSchema, type SiteSettings } from '@qtech-ems/contracts';
import { json, notFound, type MockHandler } from './types';

const SITE = 'site1';

/** `?mdi=off` in the page URL shows a site whose contract MDI was never set; otherwise it is 750 kW. */
const mdiOff = () =>
  typeof location !== 'undefined' && new URLSearchParams(location.search).get('mdi') === 'off';

let edits: Partial<SiteSettings> = {};

/** Test helper: back to the seeded values. */
export function resetMockSettings(): void {
  edits = {};
}

/** GET/PUT /settings/site/:id for the single demo site. The mock does not enforce roles (the UI does). */
export const settingsHandler: MockHandler = ({ path, method, body }) => {
  const m = /^\/settings\/site\/([^/]+)$/.exec(path);
  if (!m) return undefined;
  const siteId = decodeURIComponent(m[1]!);
  if (siteId !== SITE) return notFound(`site "${siteId}" not found`);
  if (method === 'PUT') {
    const parsed = SiteSettingsUpdateSchema.safeParse(body);
    if (!parsed.success)
      return json({ statusCode: 400, error: 'Bad Request', message: parsed.error.message }, 400);
    edits = { ...edits, ...parsed.data };
  } else if (method !== 'GET') return undefined;
  const settings: SiteSettings = {
    siteId,
    contractMdiKw: mdiOff() ? null : 750,
    emissionFactorKgPerKwh: null,
    ...edits,
  };
  return json(settings);
};
