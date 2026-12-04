import type { RouteAccess } from "../permissions";

/**
 * Routes of the `alarms` feature that the v2 alarm API (B1.10) adds. The W5 paths (`/alarms/active`,
 * `/alarms/history`, `POST /alarms/:id/ack`) stay in `core.ts`; the rules paths are in `alarm-rules.ts`.
 * `/alarms/counts`, `/alarms/ack` and the rules paths are registered before `/alarms/:id` in the controllers.
 */
export const alarmsRoutes: Record<string, RouteAccess> = {
  "GET /alarms": "data.read",
  "GET /alarms/counts": "data.read",
  "GET /alarms/:id": "data.read",
  "POST /alarms/ack": "alarms.ack",
};
