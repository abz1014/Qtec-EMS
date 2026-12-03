import type { RouteAccess } from "../permissions";

/**
 * Routes of the `kpi` feature. Empty until the feature's controller task adds its entries here (and the
 * matching fragment in apps/api/openapi/kpi.yaml). A route that is not listed cannot ship.
 */
export const kpiRoutes: Record<string, RouteAccess> = {};
