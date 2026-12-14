import type { RouteAccess } from "../permissions";

/**
 * Routes of the `reports` feature (B5.4e). Matching fragment: apps/api/openapi/reports.yaml.
 * The run routes need `reports.run` (viewer); who may see a run is decided by the service: the requester, or
 * `reports.read.all` (engineer). Another user's run is a 404, exactly like an unknown id.
 */
export const reportsRoutes: Record<string, RouteAccess> = {
  "GET /reports/templates": "data.read",
  "POST /reports/preview": "reports.run",
  "POST /reports/runs": "reports.run",
  "GET /reports/runs": "reports.run",
  "GET /reports/runs/:id": "reports.run",
  "GET /reports/runs/:id/file": "reports.run",
};
