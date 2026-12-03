import { SiteSettingsUpdateSchema, type SiteSettings } from '@qtech-ems/contracts';
import { json, notFound, type MockHandler } from './types';

const SITE = 'site1';
let state: SiteSettings = fresh();

function fresh(): SiteSettings {
  return { siteId: SITE, contractMdiKw: 1500, emissionFactorKgPerKwh: 0.45, updatedAt: null };
}

/** Test helper: back to the seeded values. */
export function resetMockSettings(): void {
  state = fresh();
}

/** GET/PUT /settings/site/:id for the single demo site. The mock does not enforce roles (the UI does). */
export const settingsHandler: MockHandler = ({ path, method, body }) => {
  const m = /^\/settings\/site\/([^/]+)$/.exec(path);
  if (!m) return undefined;
  if (decodeURIComponent(m[1]!) !== SITE) return notFound(`site "${m[1]}" not found`);
  if (method === 'PUT') {
    const parsed = SiteSettingsUpdateSchema.safeParse(body);
    if (!parsed.success)
      return json({ statusCode: 400, error: 'Bad Request', message: parsed.error.message }, 400);
    state = { ...state, ...parsed.data, updatedAt: new Date().toISOString() };
  }
  return json(state);
};
