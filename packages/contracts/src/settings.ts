/**
 * Site settings (AD-A1): stored in app.site_setting as one JSON object per key, `{"v": <number>}`.
 * Contract MDI is the maximum demand the site agreed with its utility; the Plant Summary uses it as a limit.
 */
export const SETTING_CONTRACT_MDI_KW = 'contract_mdi_kw';
export const SETTING_EMISSION_FACTOR = 'emission_factor_kg_per_kwh';

/** GET /api/v1/settings/site/:id. A value that was never set is null (never 0). */
export interface SiteSettings {
  siteId: string;
  contractMdiKw: number | null;
  emissionFactorKgPerKwh: number | null;
}

/** Reads a positive finite number out of a stored `{v: n}` value; anything else is "not set". */
export function settingNumber(value: unknown): number | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = (value as { v?: unknown }).v;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}
