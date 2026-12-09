import type { RouteAccess } from "../permissions";

/**
 * Routes of the `alarms` feature that the v2 alarm API (B1.10) adds. The W5 paths (`/alarms/active`,
 * `/alarms/history`, `POST /alarms/:id/ack`) stay in `core.ts`; the rules paths are in `alarm-rules.ts`.
 * `/alarms/counts` and `/alarms/ack` are declared before `/alarms/:id` in the controller; the rules paths are
 * in their own controller (the router prefers static segments over `:id` in any case).
 */
export const alarmsRoutes: Record<string, RouteAccess> = {
  "GET /alarms": "data.read",
  "GET /alarms/counts": "data.read",
  "GET /alarms/:id": "data.read",
  "POST /alarms/ack": "alarms.ack",
  "POST /alarms/:id/shelve": "alarms.shelve",
  "DELETE /alarms/:id/shelve": "alarms.shelve",
};
