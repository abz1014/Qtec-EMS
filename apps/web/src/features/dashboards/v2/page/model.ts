import type { LibraryItem } from '@qtech-ems/contracts';

/** Why a built-in dashboard cannot be edited (card menu and library menu show it as the disabled reason). */
export const BUILTIN_EDIT_REASON = 'Built-in dashboard: copy it to edit';
export const NO_EDIT_ROLE_REASON = 'Your role cannot edit dashboards.';
export const SHARED_EDIT_REASON = 'Only engineers and admins can change shared dashboards.';

/** System dashboards have stable library ids `sys-<folder>-<item>` (SD1). */
export const isSystemDocId = (id: string): boolean => id.startsWith('sys-');

export interface EditPermissions {
  /** `library.write.private` / `library.write.shared`; both false until the session is known. */
  canPrivate: boolean;
  canShared: boolean;
  /** Session still loading: nothing is denied (the API enforces the role anyway). */
  unknown?: boolean;
}

/** undefined = editing allowed. */
export function editDeniedReason(
  docId: string,
  item: Pick<LibraryItem, 'scope'> | null,
  perms: EditPermissions,
): string | undefined {
  if (isSystemDocId(docId)) return BUILTIN_EDIT_REASON;
  if (perms.unknown) return undefined;
  if (item?.scope === 'shared') return perms.canShared ? undefined : SHARED_EDIT_REASON;
  return perms.canPrivate ? undefined : NO_EDIT_ROLE_REASON;
}

/** Route of a stored dashboard in the My Dashboards folder. */
export const myDashboardPath = (id: string): string => `/dashboards/my/${encodeURIComponent(id)}`;

/** Name of the private copy made from a built-in dashboard. */
export const copyName = (name: string): string => `Copy of ${name}`;

/** Text of the Private line under a stored dashboard (mockup `.pl-private`). */
export function privateLine(name: string, shared = false): string {
  return shared ? `${name} - shared dashboard` : `${name} - your own editable copy`;
}
