import type { RouteAccess } from "../permissions";

/** Routes of the `energy-guard` feature (fragment: apps/api/openapi/energy-guard.yaml). A route that is not listed cannot ship. */
export const energyGuardRoutes: Record<string, RouteAccess> = {
  "GET /energy-guard/held": "data.read",
  "GET /energy-guard/held/:id": "data.read",
  "GET /energy-guard/reviews": "data.read",
  "GET /energy-guard/report-notes": "data.read",
  "POST /energy-guard/held/:id/review": "energy.review",
};
