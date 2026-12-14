import type { RouteAccess } from "../permissions";

/** Routes of the `incidents` feature (read API; the incident UI is B2.3). */
export const incidentsRoutes: Record<string, RouteAccess> = {
  "GET /incidents": "data.read",
  "GET /incidents/:id": "data.read",
  "GET /incidents/:id/alarms": "data.read",
};
