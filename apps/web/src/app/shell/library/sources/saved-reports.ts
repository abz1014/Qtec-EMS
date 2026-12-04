import type { LibraryItemSummary } from '@qtech-ems/contracts';
import { LIBRARY_SPECS, type LibFolder, type LibItem } from '../../librarySpec';
import { memoryRuns } from '@/features/reports/v2/savedRuns';
import { templateByTitle } from '@/features/reports/v2/templates';
import type { LibrarySource, StoredLibrary } from './types';

const stamp = (i: { createdAt: string | null; updatedAt: string | null }) =>
  i.updatedAt ?? i.createdAt ?? '';

/**
 * Library source of the saved-reports tab. Owner: R1a. Rows are the stored report runs (`GET /library?kind=report`,
 * newest first, own and shared) plus this session's in-memory Preview runs. `stored` null (not loaded, or the
 * dispatcher does not load kind `report` yet) lists only the session runs. The static mockup rows are the four
 * sample runs that fixture mode seeds (`w2/r1a.ts`), so they show only there, never as real items.
 */
export function buildSavedReportsSource(stored: StoredLibrary = null): LibrarySource | null {
  const base = LIBRARY_SPECS['saved-reports'];
  if (!base) return null;
  const folders = (): LibFolder[] => {
    const sample: LibItem[] =
      stored === null ? base.folders[0]!.items.map((item) => ({ ...item, system: true })) : [];
    const rows: { at: string; item: LibItem }[] = [
      ...memoryRuns().map((m) => ({
        at: m.createdAt,
        item: { id: m.id, name: m.name, badge: 'Preview' } satisfies LibItem,
      })),
      ...[...(stored?.mine ?? []), ...(stored?.shared ?? [])].map((i: LibraryItemSummary) => ({
        at: stamp(i),
        item: {
          id: i.id,
          name: i.name,
          apiId: i.id,
          revision: i.revision,
          ...(templateByTitle(i.folder)?.preview ? { badge: 'Preview' } : {}),
        } satisfies LibItem,
      })),
    ];
    rows.sort((a, b) => b.at.localeCompare(a.at));
    return [{ ...base.folders[0]!, items: [...rows.map((r) => r.item), ...sample] }];
  };
  return { spec: base, folders };
}
