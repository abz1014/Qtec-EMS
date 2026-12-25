/**
 * Single source of truth for roles, permissions and route access (EMS-DOC-003 AD-A3).
 * The API enforces it (AuthGuard + @Requires) and the web app reads it to enable/disable controls and
 * explain why. The role-matrix e2e test is generated from ROUTE_ACCESS, so a route that is not listed
 * here cannot ship.
 */
import {
  CORE_ROUTES,
  alarmsRoutes,
  alarmRulesRoutes,
  incidentsRoutes,
  auditRoutes,
  trendsRoutes,
  deviceExtRoutes,
  topologyRoutes,
  securityRoutes,
  reportsRoutes,
  kpiRoutes,
  costRoutes,
  weatherRoutes,
  productionCalendarRoutes,
  billingRoutes,
  energyGuardRoutes,
} from "./routes";

export const ROLES = ["viewer", "operator", "engineer", "admin"] as const;
export type Role = (typeof ROLES)[number];

/** viewer < operator < engineer < admin. */
export function roleAtLeast(role: Role, minimum: Role): boolean {
  return ROLES.indexOf(role) >= ROLES.indexOf(minimum);
}

/** Permission name -> minimum role that holds it. */
export const PERMISSIONS = {
  /** Read measurements, devices, overview, live stream. */
  "data.read": "viewer",
  /** Create/edit/delete own (private) library items. */
  "library.write.private": "operator",
  /** Create/edit/delete shared library items. */
  "library.write.shared": "engineer",
  /** Save the hierarchy. */
  "hierarchy.write": "engineer",
  /** Change site inputs: tariff settings, weather location, KPI inputs. */
  "settings.write": "engineer",
  /** Change "Limits and targets" (contract MDI, emission factor, the limits readings are compared against). */
  "limits.write": "admin",
  /** Acknowledge alarms. */
  "alarms.ack": "operator",
  /** Create/edit/delete alarm rules. */
  "alarms.rules.write": "engineer",
  /** Shelve and unshelve alarms. */
  "alarms.shelve": "operator",
  /** Edit device settings (rated current, nominal voltage). */
  "devices.settings.write": "engineer",
  /** Set or clear the retirement date of a retired meter (it decides which past totals count the meter). */
  "devices.retirement.write": "admin",
  /** Change security settings (password policy, idle timeout, retention). */
  "security.manage": "admin",
  /** Preview, run and download own reports. */
  "reports.run": "viewer",
  /** List and download other users' report runs. */
  "reports.read.all": "engineer",
  /** Create/disable users, change roles, reset passwords, revoke sessions. */
  "users.manage": "admin",
  /** Add, edit and delete tariff versions (C-3, OD-06). */
  "tariff.manage": "admin",
  /** Add, edit and delete production calendar rules: the day start and the shifts (F-1). */
  "calendar.manage": "admin",
  /** Utility connections, their incomers, billing day and sanctioned load (F-4). */
  "billing.manage": "admin",
  /** Enter, move and delete bill dates (F-4, owner answer N-3). */
  "billing.dates.write": "engineer",
  /** Accept or reject a held energy reading (owner 2026-12-24). */
  "energy.review": "engineer",
  /** Read the audit log. */
  "audit.read": "admin",
} as const satisfies Record<string, Role>;
export type Permission = keyof typeof PERMISSIONS;
export const PERMISSION_NAMES = Object.keys(PERMISSIONS) as Permission[];

export function hasPermission(role: Role, permission: Permission): boolean {
  return roleAtLeast(role, PERMISSIONS[permission]);
}

/** Permissions held by a role (what GET /auth/me returns). */
export function permissionsForRole(role: Role): Permission[] {
  return PERMISSION_NAMES.filter((p) => hasPermission(role, p));
}

/**
 * Access rule of an API route: 'public' (no session), 'authenticated' (any signed-in user), or the
 * permission required.
 */
export type RouteAccess = "public" | "authenticated" | Permission;

/**
 * Routes below `/api/v1`, keyed `"<METHOD> <path>"` with `:param` placeholders. Composed from the per-feature
 * files in `./routes/` so each controller task edits only its own file.
 */
export const ROUTE_ACCESS: Record<string, RouteAccess> = {
  ...CORE_ROUTES,
  ...alarmsRoutes,
  ...alarmRulesRoutes,
  ...incidentsRoutes,
  ...auditRoutes,
  ...trendsRoutes,
  ...deviceExtRoutes,
  ...topologyRoutes,
  ...securityRoutes,
  ...reportsRoutes,
  ...kpiRoutes,
  ...costRoutes,
  ...weatherRoutes,
  ...productionCalendarRoutes,
  ...billingRoutes,
  ...energyGuardRoutes,
};

/** Minimum role for a route access rule ('public' -> null: no session needed). */
export function minimumRoleFor(access: RouteAccess): Role | null {
  if (access === "public") return null;
  if (access === "authenticated") return "viewer";
  return PERMISSIONS[access];
}

/** Header every state-changing request must carry (value "1"). */
export const CSRF_HEADER = "x-ems-csrf";
export const CSRF_VALUE = "1";
/** Name of the opaque session cookie (HttpOnly, SameSite=Strict, Path=/). */
export const SESSION_COOKIE = "ems_session";
