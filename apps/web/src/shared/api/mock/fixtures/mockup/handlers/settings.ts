import {
  LIMIT_NAMES,
  SiteSettingsUpdateSchema,
  type SiteLimits,
  type SiteSettings,
} from '@qtech-ems/contracts';
import { json, notFound, type MockHandler } from '../../../handlers/types';
import { getMockupData } from '../demo-data';
import { FIXTURE_EMISSION_FACTOR, FIXTURE_SITE_ID } from './topology';

/** The limits a new site has: none entered. */
const NOT_SET = Object.fromEntries(LIMIT_NAMES.map((n) => [n, null])) as SiteLimits;

let edits: Partial<SiteSettings> = {};

/** Test helper: back to the mockup's values. */
export function resetFixtureSettings(): void {
  edits = {};
}

/** Fixture-mode site settings (owner: FX1): contract MDI and emission factor from the mockup (kg/kWh). */
export const settingsHandler: MockHandler = ({ path, method, body }) => {
  const m = /^\/settings\/site\/([^/]+)$/.exec(path);
  if (!m) return undefined;
  const siteId = decodeURIComponent(m[1]!);
  if (siteId !== FIXTURE_SITE_ID) return notFound(`site "${siteId}" not found`);
  if (method === 'PUT') {
    const parsed = SiteSettingsUpdateSchema.safeParse(body);
    if (!parsed.success)
      return json({ statusCode: 400, error: 'Bad Request', message: parsed.error.message }, 400);
    edits = { ...edits, ...parsed.data };
  } else if (method !== 'GET') return undefined;
  const settings: SiteSettings = {
    ...NOT_SET,
    energyGuardTolerance: null,
    siteId,
    contractMdiKw: getMockupData().contractMdiKw,
    emissionFactorKgPerKwh: FIXTURE_EMISSION_FACTOR,
    demandIntervalMin: 30,
    demandMethod: 'fixed',
    ...edits,
  };
  return json(settings);
};
