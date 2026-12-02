/** Placeholder: roles only. The permission matrix arrives with the auth work (EMS-DOC-003 A9). */
export const ROLES = ["viewer", "operator", "engineer", "admin"] as const;
export type Role = (typeof ROLES)[number];
