import type { RouteAccess } from "../permissions";

/**
 * Routes of the `reports` feature. Empty until the feature's controller task adds its entries here (and the
 * matching fragment in apps/api/openapi/reports.yaml). A route that is not listed cannot ship.
 */
export const reportsRoutes: Record<string, RouteAccess> = {};
