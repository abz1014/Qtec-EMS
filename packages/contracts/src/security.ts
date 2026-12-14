/**
 * Security settings (rev3 G6): the admin-only `GET/PUT /settings/security` over ten of the global system
 * settings (AD-B12). The value schemas are the ones in system-settings.ts; this file adds the DTOs and the bounds the
 * API quotes in its 400 answers and the page (B4.3b) shows next to each field.
 */
import { z } from "zod";
import {
  AUDIT_RETENTION_MIN_DAYS,
  SYSTEM_SETTING_SCHEMAS,
  type SystemSettingValue,
} from "./system-settings";

export const SECURITY_SETTING_KEYS = [
  "session_idle_minutes",
  "password_min_length",
  "password_history",
  "lockout_threshold",
  "lockout_minutes",
  "alarm_retention_days",
  "audit_retention_days",
  "report_retention_days",
  "incident_window_s",
  "incident_quiet_s",
] as const;
export type SecuritySettingKey = (typeof SECURITY_SETTING_KEYS)[number];

export type SecuritySettingValues = {
  [K in SecuritySettingKey]: SystemSettingValue<K>;
};

/** Inclusive bounds of each key; `nullable` = null clears it (`session_idle_minutes`: use the env limit; `audit_retention_days`: keep forever). */
export interface SecuritySettingBounds {
  min: number;
  max: number;
  nullable: boolean;
}

export const SECURITY_SETTING_BOUNDS: Record<
  SecuritySettingKey,
  SecuritySettingBounds
> = {
  session_idle_minutes: { min: 5, max: 7 * 24 * 60, nullable: true },
  password_min_length: { min: 8, max: 128, nullable: false },
  password_history: { min: 0, max: 24, nullable: false },
  lockout_threshold: { min: 3, max: 50, nullable: false },
  lockout_minutes: { min: 1, max: 1440, nullable: false },
  alarm_retention_days: { min: 1, max: 36500, nullable: false },
  audit_retention_days: {
    min: AUDIT_RETENTION_MIN_DAYS,
    max: 36500,
    nullable: true,
  },
  report_retention_days: { min: 1, max: 36500, nullable: false },
  incident_window_s: { min: 1, max: 3600, nullable: false },
  incident_quiet_s: { min: 1, max: 86400, nullable: false },
};

/** GET /settings/security, and the answer of PUT. */
export interface SecuritySettingsDto {
  values: SecuritySettingValues;
  bounds: Record<SecuritySettingKey, SecuritySettingBounds>;
  /** The SESSION_IDLE_MINUTES limit of this install: `session_idle_minutes` may not exceed it. */
  sessionIdleEnvMaxMinutes: number;
}

/** PUT /settings/security body: any subset of the keys (at least one); unknown keys are refused. */
export const SecuritySettingsUpdateSchema = /* @__PURE__ */ z
  .object({
    session_idle_minutes: SYSTEM_SETTING_SCHEMAS.session_idle_minutes,
    password_min_length: SYSTEM_SETTING_SCHEMAS.password_min_length,
    password_history: SYSTEM_SETTING_SCHEMAS.password_history,
    lockout_threshold: SYSTEM_SETTING_SCHEMAS.lockout_threshold,
    lockout_minutes: SYSTEM_SETTING_SCHEMAS.lockout_minutes,
    alarm_retention_days: SYSTEM_SETTING_SCHEMAS.alarm_retention_days,
    audit_retention_days: SYSTEM_SETTING_SCHEMAS.audit_retention_days,
    report_retention_days: SYSTEM_SETTING_SCHEMAS.report_retention_days,
    incident_window_s: SYSTEM_SETTING_SCHEMAS.incident_window_s,
    incident_quiet_s: SYSTEM_SETTING_SCHEMAS.incident_quiet_s,
  })
  .partial()
  .strict();
export type SecuritySettingsUpdate = z.infer<
  typeof SecuritySettingsUpdateSchema
>;
