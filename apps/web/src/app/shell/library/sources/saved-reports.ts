import type { LibraryItemSummary } from '@qtech-ems/contracts';
import { LIBRARY_SPECS, type LibFolder, type LibItem } from '../../librarySpec';
import { isFixtureMode } from '@/shared/api/mock/fixtureMode';
import { memoryRuns } from '@/features/reports/v2/savedRuns';
import { templateByTitle } from '@/features/reports/v2/templates';
import type { LibrarySource, StoredLibrary } from './types';

/** The four sample runs of the mockup exist only in the mock build (VITE_MOCK) or fixture mode, never against a real API. */
const isSampleMode = () => import.meta.env.VITE_MOCK === '1' || isFixtureMode();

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
      stored === null && isSampleMode()
        ? base.folders[0]!.items.map((item) => ({ ...item, system: true }))
        : [];
    const scoped = (i: LibraryItemSummary, scope: 'private' | 'shared') => ({ i, scope });
    const rows: { at: string; item: LibItem }[] = [
      ...memoryRuns().map((m) => ({
        at: m.createdAt,
        item: { id: m.id, name: m.name, badge: 'Preview' } satisfies LibItem,
      })),
      ...[
        ...(stored?.mine ?? []).map((i) => scoped(i, 'private')),
        ...(stored?.shared ?? []).map((i) => scoped(i, 'shared')),
      ].map(({ i, scope }) => ({
        at: stamp(i),
        item: {
          id: i.id,
          name: i.name,
          apiId: i.id,
          revision: i.revision,
          scope,
          ...(templateByTitle(i.folder)?.preview ? { badge: 'Preview' } : {}),
        } satisfies LibItem,
      })),
    ];
    rows.sort((a, b) => b.at.localeCompare(a.at));
    return [{ ...base.folders[0]!, items: [...rows.map((r) => r.item), ...sample] }];
  };
  return { spec: base, folders };
}
