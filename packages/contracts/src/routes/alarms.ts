import type { RouteAccess } from "../permissions";

/**
 * Routes of the `alarms` feature. Empty until the feature's controller task adds its entries here (and the
 * matching fragment in apps/api/openapi/alarms.yaml). A route that is not listed cannot ship.
 */
export const alarmsRoutes: Record<string, RouteAccess> = {};
