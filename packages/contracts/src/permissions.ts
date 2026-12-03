/**
 * Single source of truth for roles, permissions and route access (EMS-DOC-003 AD-A3).
 * The API enforces it (AuthGuard + @Requires) and the web app reads it to enable/disable controls and
 * explain why. The role-matrix e2e test is generated from ROUTE_ACCESS, so a route that is not listed
 * here cannot ship.
 */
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
  /** Change site settings (contract MDI, emission factor). */
  "settings.write": "engineer",
  /** Acknowledge alarms. */
  "alarms.ack": "operator",
  /** Create/edit/delete alarm rules. */
  "alarms.rules.write": "engineer",
  /** View, edit and test alarm outputs (the one write path to the plant; see EMS-DOC-001). */
  "outputs.manage": "admin",
  /** Create/disable users, change roles, reset passwords, revoke sessions. */
  "users.manage": "admin",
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

/** Routes below `/api/v1`, keyed `"<METHOD> <path>"` with `:param` placeholders. */
export const ROUTE_ACCESS: Record<string, RouteAccess> = {
  "GET /health": "public",
  "POST /auth/login": "public",
  "POST /auth/logout": "authenticated",
  "GET /auth/me": "authenticated",
  "GET /auth/sessions": "authenticated",
  "DELETE /auth/sessions/:id": "authenticated",
  "POST /auth/password": "authenticated",
  "GET /users": "users.manage",
  "POST /users": "users.manage",
  "PATCH /users/:id": "users.manage",
  "POST /users/:id/password": "users.manage",
  "DELETE /users/:id/sessions": "users.manage",
  "GET /audit": "audit.read",
  "GET /devices": "data.read",
  "GET /devices/:id": "data.read",
  "GET /devices/:id/tags": "data.read",
  "GET /devices/:id/latest": "data.read",
  "GET /devices/:id/tags/:key/trend": "data.read",
  "GET /energy": "data.read",
  "GET /energy/nodes": "data.read",
  "GET /events": "data.read",
  "GET /data-health": "data.read",
  "GET /sites": "data.read",
  "GET /hierarchy": "data.read",
  "PUT /hierarchy": "hierarchy.write",
  "GET /hierarchy/revisions": "data.read",
  "GET /hierarchy/revisions/:revision": "data.read",
  "GET /nodes/:id/energy-balance": "data.read",
  "GET /settings/site/:id": "data.read",
  "PUT /settings/site/:id": "settings.write",
  "GET /library": "data.read",
  "GET /library/items/:id": "data.read",
  // Scope 'shared' additionally needs library.write.shared (checked against the body / stored item).
  "POST /library/items": "library.write.private",
  "PUT /library/items/:id": "library.write.private",
  "PATCH /library/items/:id": "library.write.private",
  "DELETE /library/items/:id": "library.write.private",
  "GET /overview": "data.read",
  "GET /alarms/active": "data.read",
  "GET /alarms/history": "data.read",
  "POST /alarms/:id/ack": "alarms.ack",
  "GET /alarms/rules": "data.read",
  "POST /alarms/rules": "alarms.rules.write",
  "PUT /alarms/rules/:id": "alarms.rules.write",
  "DELETE /alarms/rules/:id": "alarms.rules.write",
  "GET /alarm-outputs": "outputs.manage",
  "PUT /alarm-outputs": "outputs.manage",
  "GET /alarm-outputs/status": "outputs.manage",
  "POST /alarm-outputs/:id/test": "outputs.manage",
  "GET /live": "data.read",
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
