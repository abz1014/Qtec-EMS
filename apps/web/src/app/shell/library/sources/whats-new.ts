import { RELEASES } from '@/features/whats-new/releases';
import { LIBRARY_SPECS } from '../../librarySpec';
import type { LibrarySource } from './types';

/** Library source of the whats-new tab. Owner: R1a. One read-only row per build-time release note (latest first). */
export function buildWhatsNewSource(): LibrarySource | null {
  const base = LIBRARY_SPECS['whats-new'];
  if (!base) return null;
  return {
    spec: base,
    folders: () => [
      {
        ...base.folders[0]!,
        items: RELEASES.map((r) => ({ id: r.id, name: r.menu, system: true })),
      },
    ],
  };
}
