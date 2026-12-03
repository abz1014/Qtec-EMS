import { PERMISSIONS, type Permission, type Role } from '@qtech-ems/contracts';
import type { ReactElement, ReactNode } from 'react';
import { DisabledReason, EmptyState } from '@/design';
import { useAuth } from './AuthProvider';

const ROLE_PLURAL: Record<Role, string> = {
  viewer: 'Viewers',
  operator: 'Operators',
  engineer: 'Engineers',
  admin: 'Administrators',
};
export const ROLE_LABEL: Record<Role, string> = {
  viewer: 'Viewer',
  operator: 'Operator',
  engineer: 'Engineer',
  admin: 'Administrator',
};

/** Plain-language reason a control is off, e.g. "Engineers can change this". */
export function permissionReason(permission: Permission): string {
  const min = PERMISSIONS[permission];
  return min === 'admin'
    ? 'Only administrators can change this'
    : `${ROLE_PLURAL[min]} can change this`;
}

/** Reason shown when a whole page is closed to the user (as opposed to one disabled control). */
function pageReason(permission: Permission): string {
  const min = PERMISSIONS[permission];
  return min === 'admin'
    ? 'Only administrators can open this page.'
    : `${ROLE_PLURAL[min]} and above can open this page.`;
}

/** Null when the current user holds the permission, otherwise the reason text (for DisabledReason). */
export function useDisabledReason(permission: Permission): string | null {
  const { can } = useAuth();
  return can(permission) ? null : permissionReason(permission);
}

/**
 * Wraps one control: without the permission it is disabled (still focusable) with a tooltip explaining why.
 *   <Gate permission="hierarchy.write"><button>Save</button></Gate>
 */
export function Gate({ permission, children }: { permission: Permission; children: ReactElement }) {
  const reason = useDisabledReason(permission);
  return <DisabledReason reason={reason}>{children}</DisabledReason>;
}

/** Renders children only for users holding the permission; otherwise `fallback` (default: a notice). */
export function RequireRole({
  permission,
  children,
  fallback,
}: {
  permission: Permission;
  children: ReactNode;
  fallback?: ReactNode;
}) {
  const { can, status } = useAuth();
  if (status === 'loading') return null;
  if (can(permission)) return <>{children}</>;
  return (
    <>
      {fallback ?? (
        <div className="mx-auto mt-8 max-w-xl">
          <EmptyState
            as="h1"
            title="You do not have access to this page"
            description={pageReason(permission)}
          />
        </div>
      )}
    </>
  );
}
