import type { RouteAccess } from "../permissions";

/**
 * Routes of the `topology` feature. Empty until the feature's controller task adds its entries here (and the
 * matching fragment in apps/api/openapi/topology.yaml). A route that is not listed cannot ship.
 */
export const topologyRoutes: Record<string, RouteAccess> = {};
