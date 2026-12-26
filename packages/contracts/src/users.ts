/** Users admin and audit payloads (EMS-DOC-003 AD-A3 / AD-A5). Timestamps are ISO 8601 UTC. */
import { z } from "zod";
import { RoleSchema } from "./auth";

export const USERNAME_PATTERN = /^[A-Za-z0-9._-]{3,64}$/;
/** Default minimum length of a new password (no composition rules: length wins); the `password_min_length` setting overrides it. */
export const PASSWORD_MIN_LENGTH = 10;
/** Lowest value the `password_min_length` setting accepts; the request schema lets this much through and the API enforces the setting. */
export const PASSWORD_MIN_LENGTH_FLOOR = 8;
export const PASSWORD_MAX_LENGTH = 256;

export const UsernameSchema = /* @__PURE__ */ z
  .string()
  .regex(USERNAME_PATTERN, "3-64 letters, digits, . _ -");
export const NewPasswordSchema = /* @__PURE__ */ z
  .string()
  .min(PASSWORD_MIN_LENGTH_FLOOR)
  .max(PASSWORD_MAX_LENGTH);

/** A user as listed by the admin endpoints. Never contains the password hash. */
export const UserDtoSchema = /* @__PURE__ */ z.object({
  id: /* @__PURE__ */ z.string(),
  username: /* @__PURE__ */ z.string(),
  displayName: /* @__PURE__ */ z.string(),
  role: RoleSchema,
  disabled: /* @__PURE__ */ z.boolean(),
  failedCount: /* @__PURE__ */ z.number().int(),
  /** Set while the account is locked after repeated failures. */
  lockedUntil: /* @__PURE__ */ z.string().nullable(),
  passwordChangedAt: /* @__PURE__ */ z.string(),
});
export type UserDto = z.infer<typeof UserDtoSchema>;

/** POST /users */
export const CreateUserRequestSchema = /* @__PURE__ */ z.object({
  username: UsernameSchema,
  displayName: /* @__PURE__ */ z.string().trim().min(1).max(100),
  role: RoleSchema,
  password: NewPasswordSchema,
});
export type CreateUserRequest = z.infer<typeof CreateUserRequestSchema>;

/**
 * PATCH /users/:id. Changing the role or disabling revokes the user's sessions. `unlock` clears a
 * lockout. You cannot change your own role/disabled flag, nor remove the last active admin.
 */
export const UpdateUserRequestSchema = /* @__PURE__ */ z
  .object({
    displayName: /* @__PURE__ */ z.string().trim().min(1).max(100).optional(),
    role: RoleSchema.optional(),
    disabled: /* @__PURE__ */ z.boolean().optional(),
    unlock: /* @__PURE__ */ z.literal(true).optional(),
    /** With `role` and `disabled`: the value the change was made from. Another one stored by then is a 409. */
    roleWas: RoleSchema.optional(),
    disabledWas: /* @__PURE__ */ z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "nothing to change" })
  .refine((v) => (v.role === undefined) === (v.roleWas === undefined), {
    path: ["roleWas"],
    message: "role and roleWas are sent together",
  })
  .refine((v) => (v.disabled === undefined) === (v.disabledWas === undefined), {
    path: ["disabledWas"],
    message: "disabled and disabledWas are sent together",
  });
export type UpdateUserRequest = z.infer<typeof UpdateUserRequestSchema>;

/** POST /users/:id/password (admin reset; revokes all of the user's sessions). */
export const SetPasswordRequestSchema = /* @__PURE__ */ z.object({
  password: NewPasswordSchema,
});
export type SetPasswordRequest = z.infer<typeof SetPasswordRequestSchema>;

/** POST /auth/password (self service; keeps the current session, revokes the others). */
export const ChangePasswordRequestSchema = /* @__PURE__ */ z.object({
  currentPassword: /* @__PURE__ */ z.string().min(1).max(1024),
  newPassword: NewPasswordSchema,
});
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequestSchema>;

/** DELETE /users/:id/sessions */
export const RevokeSessionsResponseSchema = /* @__PURE__ */ z.object({
  revoked: /* @__PURE__ */ z.number().int(),
});
export type RevokeSessionsResponse = z.infer<
  typeof RevokeSessionsResponseSchema
>;

/** Audit actions written by the API. */
export const AUDIT_ACTIONS = [
  "login_ok",
  "login_fail",
  "login_locked",
  "logout",
  "session_revoke",
  "password_change",
  "password_policy_rejected",
  "user_create",
  "user_update",
  "user_password_reset",
  "user_sessions_revoke",
  "settings_update",
  "hierarchy.save",
  "library_create",
  "library_update",
  "library_rename",
  "library_delete",
  "alarm_ack",
  "alarm_rule_create",
  "alarm_rule_update",
  "alarm_rule_delete",
  "alarm_ack_bulk",
  "alarm_rule_enable",
  "alarm_rule_disable",
  "alarm_rule_migrate",
  "audit_export",
  "alarm_shelve",
  "alarm_unshelve",
  "alarm_purge",
  "device_settings_update",
  "device_retirement_update",
  /** Stored counter values corrected once for a wrong unit (CLI, F-5). */
  "counter_unit_correction",
  "security_settings_update",
  "audit_purge",
  "report_run",
  "report_purge",
  "kpi_denominator_update",
  /** Tariff or weather location changed in Setup (system settings). */
  "tariff_update",
  "tariff_version_create",
  "tariff_version_update",
  "tariff_version_delete",
  "production_calendar_create",
  "production_calendar_update",
  "production_calendar_delete",
  "utility_connection_create",
  "utility_connection_update",
  "utility_connection_delete",
  "utility_incomers_update",
  "sanctioned_load_create",
  "sanctioned_load_update",
  "sanctioned_load_delete",
  "bill_date_create",
  "bill_date_update",
  "bill_date_delete",
  "weather_location_update",
  "energy_held_review",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AuditEventDtoSchema = /* @__PURE__ */ z.object({
  id: /* @__PURE__ */ z.string(),
  time: /* @__PURE__ */ z.string(),
  action: /* @__PURE__ */ z.string(),
  actorId: /* @__PURE__ */ z.string().nullable(),
  actorName: /* @__PURE__ */ z.string().nullable(),
  targetType: /* @__PURE__ */ z.string().nullable(),
  targetId: /* @__PURE__ */ z.string().nullable(),
  detail: /* @__PURE__ */ z.unknown(),
  ip: /* @__PURE__ */ z.string().nullable(),
});
export type AuditEventDto = z.infer<typeof AuditEventDtoSchema>;

/** GET /audit?limit=&before= (newest first; pass `nextBefore` as `before` for the next page). */
export const AuditPageSchema = /* @__PURE__ */ z.object({
  events: /* @__PURE__ */ z.array(AuditEventDtoSchema),
  nextBefore: /* @__PURE__ */ z.string().nullable(),
});
export type AuditPage = z.infer<typeof AuditPageSchema>;

/** Display label of every audit action (Setup > Audit viewer and the CSV export). */
export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  login_ok: "Sign-in",
  login_fail: "Failed sign-in",
  login_locked: "Account locked",
  logout: "Sign-out",
  session_revoke: "Session revoked",
  password_change: "Password changed",
  password_policy_rejected: "Password refused by policy",
  user_create: "User created",
  user_update: "User updated",
  user_password_reset: "Password reset",
  user_sessions_revoke: "User sessions revoked",
  settings_update: "Site settings updated",
  "hierarchy.save": "Hierarchy saved",
  library_create: "Library item created",
  library_update: "Library item updated",
  library_rename: "Library item renamed",
  library_delete: "Library item deleted",
  alarm_ack: "Alarm acknowledged",
  alarm_ack_bulk: "Alarms acknowledged (bulk)",
  alarm_rule_create: "Alarm rule created",
  alarm_rule_update: "Alarm rule updated",
  alarm_rule_delete: "Alarm rule deleted",
  alarm_rule_enable: "Alarm rule enabled",
  alarm_rule_disable: "Alarm rule disabled",
  alarm_rule_migrate: "Demand rule migrated",
  alarm_shelve: "Alarm shelved",
  alarm_unshelve: "Alarm unshelved",
  alarm_purge: "Alarm history purged",
  audit_export: "Audit log exported",
  audit_purge: "Audit log purged",
  device_settings_update: "Device settings updated",
  device_retirement_update: "Meter retirement date updated",
  counter_unit_correction: "Stored meter unit corrected",
  security_settings_update: "Security settings updated",
  report_run: "Report run",
  report_purge: "Report history purged",
  kpi_denominator_update: "KPI inputs updated",
  tariff_update: "Tariff updated",
  tariff_version_create: "Tariff version added",
  tariff_version_update: "Tariff version changed",
  tariff_version_delete: "Tariff version deleted",
  production_calendar_create: "Production calendar rule added",
  production_calendar_update: "Production calendar rule changed",
  production_calendar_delete: "Production calendar rule deleted",
  utility_connection_create: "Utility connection added",
  utility_connection_update: "Utility connection changed",
  utility_connection_delete: "Utility connection deleted",
  utility_incomers_update: "Utility connection main meters changed",
  sanctioned_load_create: "Sanctioned load added",
  sanctioned_load_update: "Sanctioned load changed",
  sanctioned_load_delete: "Sanctioned load deleted",
  bill_date_create: "Bill date added",
  bill_date_update: "Bill date changed",
  bill_date_delete: "Bill date deleted",
  weather_location_update: "Weather location updated",
  energy_held_review: "Held energy reading reviewed",
};

/** Action groups for the viewer's filter; every action is in exactly one group. */
export const AUDIT_ACTION_GROUPS: ReadonlyArray<{
  id: string;
  label: string;
  actions: readonly AuditAction[];
}> = [
  {
    id: "auth",
    label: "Sign-in and sessions",
    actions: [
      "login_ok",
      "login_fail",
      "login_locked",
      "logout",
      "session_revoke",
      "password_change",
      "password_policy_rejected",
    ],
  },
  {
    id: "users",
    label: "Users",
    actions: [
      "user_create",
      "user_update",
      "user_password_reset",
      "user_sessions_revoke",
    ],
  },
  {
    id: "alarms",
    label: "Alarms",
    actions: [
      "alarm_ack",
      "alarm_ack_bulk",
      "alarm_rule_create",
      "alarm_rule_update",
      "alarm_rule_delete",
      "alarm_rule_enable",
      "alarm_rule_disable",
      "alarm_rule_migrate",
      "alarm_shelve",
      "alarm_unshelve",
      "alarm_purge",
    ],
  },
  {
    id: "hierarchy",
    label: "Hierarchy and devices",
    actions: [
      "hierarchy.save",
      "device_settings_update",
      "device_retirement_update",
      "counter_unit_correction",
      "energy_held_review",
    ],
  },
  {
    id: "library",
    label: "Library",
    actions: [
      "library_create",
      "library_update",
      "library_rename",
      "library_delete",
    ],
  },
  {
    id: "reports",
    label: "Reports and exports",
    actions: ["report_run", "report_purge", "audit_export"],
  },
  {
    id: "settings",
    label: "Settings",
    actions: [
      "settings_update",
      "security_settings_update",
      "kpi_denominator_update",
      "tariff_update",
      "tariff_version_create",
      "tariff_version_update",
      "tariff_version_delete",
      "production_calendar_create",
      "production_calendar_update",
      "production_calendar_delete",
      "utility_connection_create",
      "utility_connection_update",
      "utility_connection_delete",
      "utility_incomers_update",
      "sanctioned_load_create",
      "sanctioned_load_update",
      "sanctioned_load_delete",
      "bill_date_create",
      "bill_date_update",
      "bill_date_delete",
      "weather_location_update",
      "audit_purge",
    ],
  },
];

const isoInstant = /* @__PURE__ */ z.string().datetime({ offset: true });

/** One value or a repeated / comma separated list (`action=a&action=b` or `action=a,b`). */
const stringList = /* @__PURE__ */ z.preprocess(
  (v) =>
    v === undefined
      ? undefined
      : (Array.isArray(v) ? v : [v])
          .flatMap((s) => String(s).split(","))
          .map((s) => s.trim())
          .filter((s) => s !== ""),
  z.array(z.string().max(64)).max(50).optional(),
);

/**
 * GET /audit and GET /audit/export query. `from` (inclusive) and `to` (exclusive) are ISO 8601 instants;
 * `actor`, `targetType` and `targetId` are exact matches; `before` is the id keyset cursor (`nextBefore`).
 * `limit` applies to GET /audit only (1-500, default 100).
 */
export const AuditListQuerySchema = /* @__PURE__ */ z.object({
  from: isoInstant.optional(),
  to: isoInstant.optional(),
  action: stringList,
  actor: /* @__PURE__ */ z.string().min(1).max(200).optional(),
  targetType: /* @__PURE__ */ z.string().min(1).max(64).optional(),
  targetId: /* @__PURE__ */ z.string().min(1).max(128).optional(),
  before: /* @__PURE__ */ z
    .string()
    .regex(/^\d{1,18}$/)
    .optional(),
  limit: /* @__PURE__ */ z.coerce.number().int().min(1).max(500).default(100),
});
export type AuditListQuery = z.infer<typeof AuditListQuerySchema>;

/** Hard cap of rows in one CSV export. */
export const AUDIT_EXPORT_MAX_ROWS = 100_000;
