import type { RouteAccess } from "../permissions";

/** Routes of the utility connection (bill), F-4. Matching fragment: apps/api/openapi/billing.yaml. */
export const billingRoutes: Record<string, RouteAccess> = {
  "GET /billing/sites/:siteId": "data.read",
  "POST /billing/sites/:siteId/connections": "billing.manage",
  "PUT /billing/sites/:siteId/connections/:id": "billing.manage",
  "DELETE /billing/sites/:siteId/connections/:id": "billing.manage",
  "PUT /billing/sites/:siteId/connections/:id/incomers": "billing.manage",
  "POST /billing/sites/:siteId/connections/:id/sanctioned-loads":
    "billing.manage",
  "PUT /billing/sites/:siteId/connections/:id/sanctioned-loads/:loadId":
    "billing.manage",
  "DELETE /billing/sites/:siteId/connections/:id/sanctioned-loads/:loadId":
    "billing.manage",
  "POST /billing/sites/:siteId/connections/:id/bill-dates":
    "billing.dates.write",
  "PUT /billing/sites/:siteId/connections/:id/bill-dates/:date":
    "billing.dates.write",
  "DELETE /billing/sites/:siteId/connections/:id/bill-dates/:date":
    "billing.dates.write",
};
