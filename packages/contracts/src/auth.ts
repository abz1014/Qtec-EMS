/** Auth payloads shared by the API and the web app (EMS-DOC-003 AD-A3 / AD-A5). */
import { z } from "zod";
import { ROLES } from "./permissions";

export const RoleSchema = /* @__PURE__ */ z.enum(ROLES);

/** POST /auth/login body. */
export const LoginRequestSchema = /* @__PURE__ */ z.object({
  username: /* @__PURE__ */ z.string().min(1).max(100),
  password: /* @__PURE__ */ z.string().min(1).max(1024),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

/** The signed-in user. */
export const AuthUserSchema = /* @__PURE__ */ z.object({
  id: /* @__PURE__ */ z.string(),
  username: /* @__PURE__ */ z.string(),
  displayName: /* @__PURE__ */ z.string(),
  role: RoleSchema,
});
export type AuthUserDto = z.infer<typeof AuthUserSchema>;

/** Response of POST /auth/login and GET /auth/me. `permissions` are PERMISSIONS keys held by the role. */
export const MeResponseSchema = /* @__PURE__ */ z.object({
  user: AuthUserSchema,
  permissions: /* @__PURE__ */ z.array(/* @__PURE__ */ z.string()),
  /** False only for AUTH=off dev mode (every request acts as "dev"). */
  authEnabled: /* @__PURE__ */ z.boolean(),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

/**
 * Response of GET /auth/session, the public "who am I" probe the web app makes on load. Unlike GET /auth/me it
 * answers 200 with `user: null` when nobody is signed in, so a signed-out first load is not a failed request.
 */
export type SessionProbeResponse = MeResponse | { user: null; authEnabled: true };

/** One entry of GET /auth/sessions (the caller's own sessions). Timestamps are ISO UTC. */
export const SessionInfoSchema = /* @__PURE__ */ z.object({
  id: /* @__PURE__ */ z.string(),
  createdAt: /* @__PURE__ */ z.string(),
  lastSeenAt: /* @__PURE__ */ z.string(),
  expiresAt: /* @__PURE__ */ z.string(),
  ip: /* @__PURE__ */ z.string().nullable(),
  userAgent: /* @__PURE__ */ z.string().nullable(),
  /** True for the session that made this request. */
  current: /* @__PURE__ */ z.boolean(),
});
export type SessionInfo = z.infer<typeof SessionInfoSchema>;

export const SessionListSchema = /* @__PURE__ */ z.array(SessionInfoSchema);
