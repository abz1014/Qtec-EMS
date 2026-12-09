import type { RouteAccess } from "../permissions";

/**
 * Routes of the `security` feature (B4.3a): the admin-only security settings. Their documentation is in
 * apps/api/openapi/security.yaml.
 */
export const securityRoutes: Record<string, RouteAccess> = {
  "GET /settings/security": "security.manage",
  "PUT /settings/security": "security.manage",
};
