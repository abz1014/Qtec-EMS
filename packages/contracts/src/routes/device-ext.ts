import type { RouteAccess } from "../permissions";

/**
 * Routes of the `device-ext` feature. Empty until the feature's controller task adds its entries here (and the
 * matching fragment in apps/api/openapi/device-ext.yaml). A route that is not listed cannot ship.
 */
export const deviceExtRoutes: Record<string, RouteAccess> = {};
