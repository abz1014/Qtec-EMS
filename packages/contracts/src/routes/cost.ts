import type { RouteAccess } from "../permissions";

/**
 * Routes of the `cost` feature. Empty until the feature's controller task adds its entries here (and the
 * matching fragment in apps/api/openapi/cost.yaml). A route that is not listed cannot ship.
 */
export const costRoutes: Record<string, RouteAccess> = {};
