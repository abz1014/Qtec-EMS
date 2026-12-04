import type { RouteAccess } from "../permissions";

/** Routes of the `cost` feature (K1). Matching fragment: apps/api/openapi/cost.yaml. */
export const costRoutes: Record<string, RouteAccess> = {
  "GET /cost": "data.read",
  "GET /cost/tariff": "data.read",
  "PUT /cost/tariff": "settings.write",
};
