import type { RouteAccess } from "../permissions";

/**
 * Routes of the `audit` feature that are new in Phase B (`GET /audit` itself is a core route).
 * Matching fragment: apps/api/openapi/audit.yaml.
 */
export const auditRoutes: Record<string, RouteAccess> = {
  "GET /audit/export": "audit.read",
};
