import type { RouteAccess } from "../permissions";

/** Routes of the `topology` feature (apps/api/openapi/topology.yaml). A route that is not listed cannot ship. */
export const topologyRoutes: Record<string, RouteAccess> = {
  "GET /topology": "data.read",
};
