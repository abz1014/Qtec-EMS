import type { RouteAccess } from "../permissions";

/**
 * Routes of the `alarm-rules` feature. Empty until the feature's controller task adds its entries here (and the
 * matching fragment in apps/api/openapi/alarm-rules.yaml). A route that is not listed cannot ship.
 */
export const alarmRulesRoutes: Record<string, RouteAccess> = {};
