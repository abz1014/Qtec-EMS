import { z } from "zod";

/** One site as listed by GET /api/v1/sites. */
export const SiteSummarySchema = /* @__PURE__ */ z.object({
  id: /* @__PURE__ */ z.string().min(1).max(64),
  name: /* @__PURE__ */ z.string(),
  timezone: /* @__PURE__ */ z.string().optional(),
});
export type SiteSummary = z.infer<typeof SiteSummarySchema>;
