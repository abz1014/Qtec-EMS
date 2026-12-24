import type { RouteAccess } from "../permissions";

/** Routes of the `device-ext` feature (fragment: apps/api/openapi/device-ext.yaml). A route that is not listed cannot ship. */
export const deviceExtRoutes: Record<string, RouteAccess> = {
  "GET /devices/:id/stats": "data.read",
  "GET /devices/:id/settings": "data.read",
  "PUT /devices/:id/settings": "devices.settings.write",
  "GET /devices/:id/retirement": "devices.retirement.write",
  "PUT /devices/:id/retirement": "devices.retirement.write",
};
