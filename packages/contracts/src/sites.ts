import { z } from "zod";

/** One site as listed by GET /api/v1/sites. */
export const SiteSummarySchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string(),
  timezone: z.string().optional(),
});
export type SiteSummary = z.infer<typeof SiteSummarySchema>;
