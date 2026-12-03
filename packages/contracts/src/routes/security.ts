import type { RouteAccess } from "../permissions";

/**
 * Routes of the `security` feature. Empty until the feature's controller task adds its entries here (and the
 * matching fragment in apps/api/openapi/security.yaml). A route that is not listed cannot ship.
 */
export const securityRoutes: Record<string, RouteAccess> = {};
