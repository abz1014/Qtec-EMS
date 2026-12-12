import { SetMetadata } from '@nestjs/common';
import { PERMISSIONS, type Permission } from '@qtech-ems/contracts';
import type { Role } from '../app-db/app.repositories';

export const IS_PUBLIC_KEY = 'ems:public';
export const ROLES_KEY = 'ems:roles';

/** Opt a route out of authentication (only /health and /auth/login). */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/** Minimum role required (roles are ordered viewer < operator < engineer < admin). */
export const Roles = (minimum: Role) => SetMetadata(ROLES_KEY, minimum);

/** Require a named permission from packages/contracts permissions.ts (the single definition). */
export const Requires = (permission: Permission) => SetMetadata(ROLES_KEY, PERMISSIONS[permission]);

export const BACKGROUND_ROUTE_KEY = 'ems:background-route';

/** A route that is never user activity (the live stream: EventSource cannot send X-Background). */
export const BackgroundRoute = () => SetMetadata(BACKGROUND_ROUTE_KEY, true);
