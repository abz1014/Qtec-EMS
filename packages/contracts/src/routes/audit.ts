import type { RouteAccess } from "../permissions";

/**
 * Routes of the `audit` feature. Empty until the feature's controller task adds its entries here (and the
 * matching fragment in apps/api/openapi/audit.yaml). A route that is not listed cannot ship.
 */
export const auditRoutes: Record<string, RouteAccess> = {};
