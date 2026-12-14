import type { RouteAccess } from "../permissions";

/** Routes of the `kpi` feature (B5.7a). Matching fragment: apps/api/openapi/kpi.yaml. */
export const kpiRoutes: Record<string, RouteAccess> = {
  "GET /kpi-denominators": "data.read",
  "PUT /kpi-denominators": "settings.write",
};
