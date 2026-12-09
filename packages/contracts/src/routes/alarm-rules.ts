import type { RouteAccess } from "../permissions";

/**
 * Routes of the `alarm-rules` feature that B1.10 adds under the W5 `/alarms/rules` paths (the W5 ones are in
 * `core.ts`): read one rule (user or built-in) and PATCH `enabled` / `priority` (also on built-in rules; 400 for a missing or mismatching `siteId`, 422 for a built-in rule of a site that is not evaluated: the first site by id), and a read-only dry run of a rule document over 7 days of history (B2.6a2).
 */
export const alarmRulesRoutes: Record<string, RouteAccess> = {
  "GET /alarms/rules/:id": "data.read",
  "PATCH /alarms/rules/:id": "alarms.rules.write",
  "POST /alarms/rules/preview": "alarms.rules.write",
};
