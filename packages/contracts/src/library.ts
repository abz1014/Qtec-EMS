/**
 * Library persistence contracts (AD-A2, AD-A5). Library items are JSON documents stored by the API
 * (`app.library_item`); `dashboard`, `report` (W6), `trend` and `alarm_view` items are writable. System items ship in code and are
 * read-only; shared and private (My) items are stored and use a revision for optimistic concurrency.
 */
import { z } from 'zod';

export const LIBRARY_KINDS = ['dashboard', 'trend', 'report', 'alarm_view'] as const;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];

/** Kinds that can be created through the API; the API and the mock each validate the doc of every one. */
export const LIBRARY_WRITABLE_KINDS = ['dashboard', 'report', 'trend', 'alarm_view'] as const;

export const LIBRARY_SCOPES = ['shared', 'private'] as const;
export type LibraryScope = (typeof LIBRARY_SCOPES)[number];

export const LIBRARY_NAME_MAX = 200;
export const LIBRARY_FOLDER_MAX = 200;

const NameSchema = /* @__PURE__ */ z.string().trim().min(1).max(LIBRARY_NAME_MAX);
const FolderSchema = /* @__PURE__ */ z.string().trim().max(LIBRARY_FOLDER_MAX);

/** POST /library/items ("Save as"). `doc` is validated per kind (DashboardDoc v1 for dashboards). */
export const CreateLibraryItemRequestSchema = /* @__PURE__ */ z.object({
  kind: /* @__PURE__ */ z.enum(LIBRARY_WRITABLE_KINDS),
  scope: /* @__PURE__ */ z.enum(LIBRARY_SCOPES),
  siteId: /* @__PURE__ */ z.string().min(1).max(64).optional(),
  name: NameSchema,
  folder: /* @__PURE__ */ FolderSchema.default(''),
  doc: /* @__PURE__ */ z.unknown(),
});
export type CreateLibraryItemRequest = z.input<typeof CreateLibraryItemRequestSchema>;

/** PUT /library/items/:id (needs If-Match: <revision>). Replaces the document. */
export const UpdateLibraryItemRequestSchema = /* @__PURE__ */ z.object({
  doc: /* @__PURE__ */ z.unknown(),
});
export type UpdateLibraryItemRequest = z.input<typeof UpdateLibraryItemRequestSchema>;

/** PATCH /library/items/:id (needs If-Match: <revision>). Rename and/or move to a folder. */
export const RenameLibraryItemRequestSchema = /* @__PURE__ */ z
  .object({ name: /* @__PURE__ */ NameSchema.optional(), folder: /* @__PURE__ */ FolderSchema.optional() })
  .refine((v) => v.name !== undefined || v.folder !== undefined, 'name or folder is required');
export type RenameLibraryItemRequest = z.input<typeof RenameLibraryItemRequestSchema>;

/** A library entry without its document (list responses). */
export interface LibraryItemSummary {
  id: string;
  kind: LibraryKind;
  /** 'system' items ship with the app and are read-only. */
  scope: LibraryScope | 'system';
  siteId: string | null;
  ownerId: string | null;
  ownerName: string | null;
  name: string;
  folder: string;
  schemaVersion: number;
  /** 0 for system items. */
  revision: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface LibraryItem extends LibraryItemSummary {
  doc: unknown;
}

export interface LibraryListResponse {
  system: LibraryItemSummary[];
  shared: LibraryItemSummary[];
  mine: LibraryItemSummary[];
}

/** 409 body details when a write used a stale revision (or the item was deleted: currentRevision null). */
export interface LibraryConflictDetails {
  currentRevision: number | null;
}
