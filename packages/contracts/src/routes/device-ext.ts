import type { RouteAccess } from "../permissions";

/** Routes of the `device-ext` feature (fragment: apps/api/openapi/device-ext.yaml). A route that is not listed cannot ship. */
export const deviceExtRoutes: Record<string, RouteAccess> = {
  "GET /devices/:id/stats": "data.read",
};
