import type { RouteAccess } from "../permissions";

/** Routes of the `cost` feature (K1). Matching fragment: apps/api/openapi/cost.yaml. */
export const costRoutes: Record<string, RouteAccess> = {
  "GET /cost": "data.read",
  "GET /cost/tariff": "data.read",
  "PUT /cost/tariff": "settings.write",
  "GET /cost/tariff/versions": "data.read",
  "POST /cost/tariff/versions": "tariff.manage",
  "POST /cost/tariff/versions/preview": "tariff.manage",
  "PUT /cost/tariff/versions/:id": "tariff.manage",
  "DELETE /cost/tariff/versions/:id": "tariff.manage",
};
