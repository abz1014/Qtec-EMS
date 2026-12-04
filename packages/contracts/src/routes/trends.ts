import type { RouteAccess } from "../permissions";

/**
 * Routes of the `trends` feature. Empty until the feature's controller task adds its entries here (and the
 * matching fragment in apps/api/openapi/trends.yaml). A route that is not listed cannot ship.
 */
export const trendsRoutes: Record<string, RouteAccess> = {};
