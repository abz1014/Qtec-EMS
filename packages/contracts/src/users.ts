/** Users admin and audit payloads (EMS-DOC-003 AD-A3 / AD-A5). Timestamps are ISO 8601 UTC. */
import { z } from "zod";
import { RoleSchema } from "./auth";

export const USERNAME_PATTERN = /^[A-Za-z0-9._-]{3,64}$/;
/** Minimum length for any new password (no composition rules: length wins). */
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 256;

export const UsernameSchema = z
  .string()
  .regex(USERNAME_PATTERN, "3-64 letters, digits, . _ -");
export const NewPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH)
  .max(PASSWORD_MAX_LENGTH);

/** A user as listed by the admin endpoints. Never contains the password hash. */
export const UserDtoSchema = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string(),
  role: RoleSchema,
  disabled: z.boolean(),
  failedCount: z.number().int(),
  /** Set while the account is locked after repeated failures. */
  lockedUntil: z.string().nullable(),
  passwordChangedAt: z.string(),
});
export type UserDto = z.infer<typeof UserDtoSchema>;

/** POST /users */
export const CreateUserRequestSchema = z.object({
  username: UsernameSchema,
  displayName: z.string().trim().min(1).max(100),
  role: RoleSchema,
  password: NewPasswordSchema,
});
export type CreateUserRequest = z.infer<typeof CreateUserRequestSchema>;

/**
 * PATCH /users/:id. Changing the role or disabling revokes the user's sessions. `unlock` clears a
 * lockout. You cannot change your own role/disabled flag, nor remove the last active admin.
 */
export const UpdateUserRequestSchema = z
  .object({
    displayName: z.string().trim().min(1).max(100).optional(),
    role: RoleSchema.optional(),
    disabled: z.boolean().optional(),
    unlock: z.literal(true).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "nothing to change" });
export type UpdateUserRequest = z.infer<typeof UpdateUserRequestSchema>;

/** POST /users/:id/password (admin reset; revokes all of the user's sessions). */
export const SetPasswordRequestSchema = z.object({
  password: NewPasswordSchema,
});
export type SetPasswordRequest = z.infer<typeof SetPasswordRequestSchema>;

/** POST /auth/password (self service; keeps the current session, revokes the others). */
export const ChangePasswordRequestSchema = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword: NewPasswordSchema,
});
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequestSchema>;

/** DELETE /users/:id/sessions */
export const RevokeSessionsResponseSchema = z.object({
  revoked: z.number().int(),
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
  "alarm_output_update",
  "alarm_output_test",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AuditEventDtoSchema = z.object({
  id: z.string(),
  time: z.string(),
  action: z.string(),
  actorId: z.string().nullable(),
  actorName: z.string().nullable(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  detail: z.unknown(),
  ip: z.string().nullable(),
});
export type AuditEventDto = z.infer<typeof AuditEventDtoSchema>;

/** GET /audit?limit=&before= (newest first; pass `nextBefore` as `before` for the next page). */
export const AuditPageSchema = z.object({
  events: z.array(AuditEventDtoSchema),
  nextBefore: z.string().nullable(),
});
export type AuditPage = z.infer<typeof AuditPageSchema>;
