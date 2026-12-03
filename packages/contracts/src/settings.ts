/**
 * Site settings (AD-A3): stored in app.site_setting as JSON objects {"v": value}. The API exposes a
 * flat, typed view of the known keys. `null` means "not set".
 */
import { z } from "zod";

/** Keys stored in app.site_setting. */
export const SITE_SETTING_KEYS = [
  "contract_mdi_kw",
  "emission_factor_kg_per_kwh",
] as const;
export type SiteSettingKey = (typeof SITE_SETTING_KEYS)[number];

/** Contract maximum demand in kW (upper bound only guards typos). */
export const MDI_MAX_KW = 10_000_000;
/** Emission factor in kg CO2 per kWh. */
export const EMISSION_FACTOR_MAX = 10;

const nullablePositive = (max: number) =>
  z.number().finite().positive().max(max).nullable();

/** PUT /settings/site/:id body. Omitted keys are left unchanged; null clears a value. */
export const SiteSettingsUpdateSchema = z
  .object({
    contractMdiKw: nullablePositive(MDI_MAX_KW).optional(),
    emissionFactorKgPerKwh: nullablePositive(EMISSION_FACTOR_MAX).optional(),
  })
  .strict();
export type SiteSettingsUpdate = z.infer<typeof SiteSettingsUpdateSchema>;

/** GET and PUT /settings/site/:id response. */
export interface SiteSettings {
  siteId: string;
  contractMdiKw: number | null;
  emissionFactorKgPerKwh: number | null;
  /** Latest change across the keys, null when nothing was ever saved. */
  updatedAt: string | null;
}
