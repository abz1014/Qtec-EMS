/**
 * Site settings (AD-A1): stored in app.site_setting as one JSON object per key, `{"v": <number>}`.
 * Contract MDI is the maximum demand the site agreed with its utility; the Plant Summary uses it as a limit.
 */
import { z } from "zod";

export const SETTING_CONTRACT_MDI_KW = "contract_mdi_kw";
export const SETTING_EMISSION_FACTOR = "emission_factor_kg_per_kwh";

/** GET and PUT /api/v1/settings/site/:id. A value that was never set is null (never 0). */
export interface SiteSettings {
  siteId: string;
  contractMdiKw: number | null;
  emissionFactorKgPerKwh: number | null;
}

/** Reads a positive finite number out of a stored `{v: n}` value; anything else is "not set". */
export function settingNumber(value: unknown): number | null {
  if (typeof value !== "object" || value === null) return null;
  const v = (value as { v?: unknown }).v;
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

/** Upper bounds only guard against typos. */
export const MDI_MAX_KW = 10_000_000;
/** kg CO2 per kWh. */
export const EMISSION_FACTOR_MAX = 10;

const nullablePositive = (max: number) =>
  z.number().finite().positive().max(max).nullable();

/** PUT /settings/site/:id body. Omitted keys are left unchanged; null clears a value. */
export const SiteSettingsUpdateSchema = /* @__PURE__ */ z
  .object({
    contractMdiKw: nullablePositive(MDI_MAX_KW).optional(),
    emissionFactorKgPerKwh: nullablePositive(EMISSION_FACTOR_MAX).optional(),
  })
  .strict();
export type SiteSettingsUpdate = z.infer<typeof SiteSettingsUpdateSchema>;
