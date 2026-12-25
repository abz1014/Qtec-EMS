import type { RouteAccess } from "../permissions";

export const productionCalendarRoutes: Record<string, RouteAccess> = {
  "GET /settings/site/:siteId/production-calendar": "data.read",
  "POST /settings/site/:siteId/production-calendar": "calendar.manage",
  "PUT /settings/site/:siteId/production-calendar/:id": "calendar.manage",
  "DELETE /settings/site/:siteId/production-calendar/:id": "calendar.manage",
  "PUT /settings/site/:siteId/week-start": "calendar.manage",
};
