import type { RouteAccess } from "../permissions";

/** Routes of the `trends` feature (fragment: apps/api/openapi/trends.yaml). A route that is not listed cannot ship. */
export const trendsRoutes: Record<string, RouteAccess> = {
  "GET /trends": "data.read",
};
