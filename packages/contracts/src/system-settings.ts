/**
 * Global system settings (AD-B12): one JSON value per key in `app.system_setting`. Read rule:
 * `value = stored row if present, else the code default` below. Bounds guard against typos.
 */
import { z } from "zod";
import { TariffDocSchema, EMPTY_TARIFF } from "./tariff";
import { WeatherLocationSchema } from "./weather";

export const SYSTEM_SETTING_KEYS = [
  "alarm_retention_days",
  "audit_retention_days",
  "report_retention_days",
  "incident_window_s",
  "incident_quiet_s",
  "session_idle_minutes",
  "password_min_length",
  "password_history",
  "lockout_threshold",
  "lockout_minutes",
  /** Tariff document (schema in tariff.ts). */
  "tariff_doc",
  /** Site location for the weather feed (schema in weather.ts); null = not set. */
  "weather_location",
  /** CO2 target per month in kgCO2e; null = no target line. */
  "co2_target_kg_per_month",
] as const;
export type SystemSettingKey = (typeof SYSTEM_SETTING_KEYS)[number];

const days = (min = 1) => z.number().int().min(min).max(36500);

/** Smallest audit retention (owner decision A6). A stored value below it reads as keep-forever (null). */
export const AUDIT_RETENTION_MIN_DAYS = 30;

/** Value schema per key. `null` where the setting can be "unset". */
export const SYSTEM_SETTING_SCHEMAS = {
  alarm_retention_days: /* @__PURE__ */ days(),
  audit_retention_days: /* @__PURE__ */ days(
    AUDIT_RETENTION_MIN_DAYS,
  ).nullable(),
  report_retention_days: /* @__PURE__ */ days(),
  incident_window_s: /* @__PURE__ */ z.number().int().min(1).max(3600),
  incident_quiet_s: /* @__PURE__ */ z.number().int().min(1).max(86400),
  session_idle_minutes: /* @__PURE__ */ z
    .number()
    .int()
    .min(5)
    .max(7 * 24 * 60)
    .nullable(),
  password_min_length: /* @__PURE__ */ z.number().int().min(8).max(128),
  password_history: /* @__PURE__ */ z.number().int().min(0).max(24),
  lockout_threshold: /* @__PURE__ */ z.number().int().min(3).max(50),
  lockout_minutes: /* @__PURE__ */ z.number().int().min(1).max(1440),
  tariff_doc: /* @__PURE__ */ TariffDocSchema,
  weather_location: /* @__PURE__ */ WeatherLocationSchema.nullable(),
  co2_target_kg_per_month: /* @__PURE__ */ z
    .number()
    .finite()
    .positive()
    .max(1e12)
    .nullable(),
} as const satisfies Record<SystemSettingKey, z.ZodType>;

export type SystemSettingValue<K extends SystemSettingKey> = z.infer<
  (typeof SYSTEM_SETTING_SCHEMAS)[K]
>;

/** Code defaults. `session_idle_minutes: null` means "use the environment default". */
export const SYSTEM_SETTING_DEFAULTS: {
  [K in SystemSettingKey]: SystemSettingValue<K>;
} = {
  alarm_retention_days: 730,
  audit_retention_days: null,
  report_retention_days: 90,
  incident_window_s: 10,
  incident_quiet_s: 60,
  session_idle_minutes: null,
  password_min_length: 10,
  password_history: 0,
  lockout_threshold: 5,
  lockout_minutes: 15,
  tariff_doc: EMPTY_TARIFF,
  weather_location: null,
  co2_target_kg_per_month: null,
};

/** Validate and return a stored value for `key`; falls back to the default when the stored value is invalid. */
export function readSystemSetting<K extends SystemSettingKey>(
  key: K,
  stored: unknown,
): SystemSettingValue<K> {
  if (stored === undefined) return SYSTEM_SETTING_DEFAULTS[key];
  const r = SYSTEM_SETTING_SCHEMAS[key].safeParse(stored);
  return r.success
    ? (r.data as SystemSettingValue<K>)
    : SYSTEM_SETTING_DEFAULTS[key];
}
