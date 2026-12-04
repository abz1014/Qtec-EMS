import type { RouteAccess } from "../permissions";

/**
 * Routes of the `incidents` feature. Empty until the feature's controller task adds its entries here (and the
 * matching fragment in apps/api/openapi/incidents.yaml). A route that is not listed cannot ship.
 */
export const incidentsRoutes: Record<string, RouteAccess> = {};
