/** Auth payloads shared by the API and the web app (EMS-DOC-003 AD-A3 / AD-A5). */
import { z } from 'zod';
import { ROLES } from './permissions';

export const RoleSchema = z.enum(ROLES);

/** POST /auth/login body. */
export const LoginRequestSchema = z.object({
  username: z.string().min(1).max(100),
  password: z.string().min(1).max(1024),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

/** The signed-in user. */
export const AuthUserSchema = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string(),
  role: RoleSchema,
});
export type AuthUserDto = z.infer<typeof AuthUserSchema>;

/** Response of POST /auth/login and GET /auth/me. `permissions` are PERMISSIONS keys held by the role. */
export const MeResponseSchema = z.object({
  user: AuthUserSchema,
  permissions: z.array(z.string()),
  /** False only for AUTH=off dev mode (every request acts as "dev"). */
  authEnabled: z.boolean(),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

/** One entry of GET /auth/sessions (the caller's own sessions). Timestamps are ISO UTC. */
export const SessionInfoSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  lastSeenAt: z.string(),
  expiresAt: z.string(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  /** True for the session that made this request. */
  current: z.boolean(),
});
export type SessionInfo = z.infer<typeof SessionInfoSchema>;

export const SessionListSchema = z.array(SessionInfoSchema);
