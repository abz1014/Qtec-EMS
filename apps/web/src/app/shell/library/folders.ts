import { LIBRARY_SPECS } from '../librarySpec';

/**
 * Folders of stored dashboards. A folder is only the `folder` text of the items in it; "Pumps" and " pumps "
 * are one folder. The built-in folder names cannot be used.
 */
export const folderKey = (name: string) => name.trim().toLowerCase();

// Each built-in name as listed; "3 - My Dashboards" also without its number.
const RESERVED = new Set(
  (LIBRARY_SPECS.dashboards?.folders ?? [])
    .flatMap((f) => [f.name, ...(f.id === 'my' ? [f.name.replace(/^\d+ - /, '')] : [])])
    .map(folderKey),
);

export const isReservedFolder = (name: string) => RESERVED.has(folderKey(name));

export const reservedFolderText = (name: string) =>
  `"${name.trim()}" is a built-in folder. Choose another name.`;

/** The name to send for a typed folder: an existing folder keeps its shown spelling. */
export const folderToSend = (typed: string, existing: readonly string[]) =>
  existing.find((n) => folderKey(n) === folderKey(typed)) ?? typed.trim();
