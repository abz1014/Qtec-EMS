import type { RouteAccess } from "../permissions";

/**
 * Routes of the `alarm-rules` feature that B1.10 adds under the W5 `/alarms/rules` paths (the W5 ones are in
 * `core.ts`): read one rule (user or built-in) and PATCH `enabled` / `priority` (also on built-in rules).
 */
export const alarmRulesRoutes: Record<string, RouteAccess> = {
  "GET /alarms/rules/:id": "data.read",
  "PATCH /alarms/rules/:id": "alarms.rules.write",
};
