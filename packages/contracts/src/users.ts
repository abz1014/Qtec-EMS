/** Users admin and audit payloads (EMS-DOC-003 AD-A3 / AD-A5). Timestamps are ISO 8601 UTC. */
import { z } from "zod";
import { RoleSchema } from "./auth";

export const USERNAME_PATTERN = /^[A-Za-z0-9._-]{3,64}$/;
/** Minimum length for any new password (no composition rules: length wins). */
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 256;

export const UsernameSchema = /* @__PURE__ */ z
  .string()
  .regex(USERNAME_PATTERN, "3-64 letters, digits, . _ -");
export const NewPasswordSchema = /* @__PURE__ */ z
  .string()
  .min(PASSWORD_MIN_LENGTH)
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
  })
  .refine((v) => Object.keys(v).length > 0, { message: "nothing to change" });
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
  "audit_export",
  "alarm_shelve",
  "alarm_unshelve",
  "alarm_purge",
  "device_settings_update",
  "security_settings_update",
  "audit_purge",
  "report_run",
  "report_purge",
  "kpi_denominator_update",
  /** Tariff or weather location changed in Setup (system settings). */
  "tariff_update",
  "weather_location_update",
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
