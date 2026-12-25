import {
  LIMIT_NAMES,
  SiteSettingsUpdateSchema,
  limitPairErrors,
  type SiteLimits,
  type SiteSettings,
} from '@qtech-ems/contracts';
import { json, notFound, type MockHandler } from './types';

const SITE = 'site1';

/** `?mdi=off` in the page URL shows a site whose contract MDI was never set; otherwise it is 750 kW. */
const mdiOff = () =>
  typeof location !== 'undefined' && new URLSearchParams(location.search).get('mdi') === 'off';

/** `?ef=off` shows a site whose emission factor was never set; otherwise the demo seed is 0.45 kgCO2e/kWh. */
const efOff = () =>
  typeof location !== 'undefined' && new URLSearchParams(location.search).get('ef') === 'off';

/** Demo seed for the emission factor (kgCO2e per kWh), also used by tools/demo/seed-demo.ps1. */
export const DEMO_EMISSION_FACTOR = 0.45;

/** The limits a new site has: none entered. */
const NOT_SET = Object.fromEntries(LIMIT_NAMES.map((n) => [n, null])) as SiteLimits;

let edits: Partial<SiteSettings> = {};

/** Registered by the billing mock: with one utility connection the contract MDI is its sanctioned load. */
export const mockOneFigure: {
  /** Undefined: no single figure, the setting holds. */
  read?: () => number | null | undefined;
  write?: (kw: number | null) => void;
  reset?: () => void;
} = {};

/** A second connection ends the single figure: the setting keeps the value in force. */
export function keepMockContractMdi(kw: number | null): void {
  edits = { ...edits, contractMdiKw: kw };
}

/** The demo site's contract MDI now (the billing mock copies it as the first sanctioned load). */
export const mockContractMdiKw = (): number | null =>
  edits.contractMdiKw !== undefined ? edits.contractMdiKw : mdiOff() ? null : 750;

/** The demo site's demand interval and method now. */
export const mockDemandSetup = (): { intervalMin: 15 | 30; method: 'fixed' | 'sliding' } => ({
  intervalMin: edits.demandIntervalMin ?? 30,
  method: edits.demandMethod ?? 'fixed',
});

/** Test helper: back to the seeded values. */
export function resetMockSettings(): void {
  edits = {};
  mockOneFigure.reset?.();
}

/** GET/PUT /settings/site/:id for the single demo site. The mock does not enforce roles (the UI does). */
export const settingsHandler: MockHandler = ({ path, method, body }) => {
  const m = /^\/settings\/site\/([^/]+)$/.exec(path);
  if (!m) return undefined;
  const siteId = decodeURIComponent(m[1]!);
  if (siteId !== SITE) return notFound(`site "${siteId}" not found`);
  const stored = (): SiteSettings => ({
    ...NOT_SET,
    energyGuardTolerance: null,
    siteId,
    contractMdiKw: mdiOff() ? null : 750,
    emissionFactorKgPerKwh: efOff() ? null : DEMO_EMISSION_FACTOR,
    demandIntervalMin: 30,
    demandMethod: 'fixed',
    ...edits,
  });
  const now = (): SiteSettings => {
    const s = stored();
    const figure = mockOneFigure.read?.();
    return figure === undefined ? s : { ...s, contractMdiKw: figure };
  };
  if (method === 'PUT') {
    const parsed = SiteSettingsUpdateSchema.safeParse(body);
    if (!parsed.success)
      return json({ statusCode: 400, error: 'Bad Request', message: parsed.error.message }, 400);
    const bad = limitPairErrors(now(), parsed.data as Partial<SiteLimits>);
    if (bad.length > 0) {
      const message = bad.map((e) => e.text).join(' ');
      return json({ statusCode: 400, error: 'Bad Request', message }, 400);
    }
    const { energyGuardToleranceWas, ...patch } = parsed.data;
    if (
      patch.energyGuardTolerance !== undefined &&
      energyGuardToleranceWas !== now().energyGuardTolerance
    ) {
      const message =
        'The tolerance was changed after you opened this page, perhaps by your own earlier save. This save was not stored. Reload the page and check before you try again.';
      return json({ statusCode: 409, error: 'Conflict', message }, 409);
    }
    edits = { ...edits, ...patch };
    if (patch.contractMdiKw !== undefined) mockOneFigure.write?.(patch.contractMdiKw);
  } else if (method !== 'GET') return undefined;
  return json(now());
};
