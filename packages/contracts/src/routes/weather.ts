import type { RouteAccess } from "../permissions";

/**
 * Routes of the `weather` feature. Empty until the feature's controller task adds its entries here (and the
 * matching fragment in apps/api/openapi/weather.yaml). A route that is not listed cannot ship.
 */
export const weatherRoutes: Record<string, RouteAccess> = {
  "GET /weather": "data.read",
  "GET /weather/location": "data.read",
  "PUT /weather/location": "settings.write",
};
