import { describe, expect, it } from 'vitest';
import type { LibraryItemSummary } from '@qtech-ems/contracts';
import { afterDeletePath } from '../../LibraryV2';
import { parseV2Route } from '../../librarySpec';
import { buildTrendsSource } from './trends';

const item = (id: string, name: string, revision = 2): LibraryItemSummary =>
  ({ id, name, revision, kind: 'trend', scope: 'private', folder: '' }) as LibraryItemSummary;

describe('trends library source (B3.4, DEV-033)', () => {
  it('has no My trends folder while nothing is saved: the six system trends and the new row only', () => {
    for (const stored of [null, { mine: [], shared: [] }]) {
      const folders = buildTrendsSource(stored)!.folders();
      expect(folders.map((f) => f.id)).toEqual(['all']);
      expect(folders[0]!.items.map((i) => i.id)).toEqual([
        'site-load',
        'site-voltage',
        'current-phase',
        'pf-reactive',
        'demand-mdi',
        'energy-meter',
        'new',
      ]);
      expect(folders[0]!.items.every((i) => i.system)).toBe(true);
    }
  });

  it('lists stored trends, own then shared, with their revision for If-Match', () => {
    const src = buildTrendsSource({
      mine: [item('t1', 'Mine', 4)],
      shared: [item('t2', 'Theirs')],
    })!;
    const folders = src.folders();
    expect(folders.map((f) => f.name)).toEqual(['Trends', 'My trends']);
    expect(folders[1]!.items).toEqual([
      { id: 't1', name: 'Mine', apiId: 't1', revision: 4, scope: 'private' },
      { id: 't2', name: 'Theirs', apiId: 't2', revision: 2, scope: 'shared', badge: 'Shared' },
    ]);
    // The library stays flat: the system rows keep their /trends/<id> paths.
    expect(src.spec.flat).toBe(true);
  });

  it('a saved trend opens /trends/my/<id>, and after a delete the library goes to a sibling', () => {
    expect(parseV2Route('/trends/my/t1')).toMatchObject({
      tab: 'trends',
      folder: 'my',
      item: 't1',
    });
    const folders = buildTrendsSource({
      mine: [item('t1', 'A'), item('t2', 'B')],
      shared: [],
    })!.folders();
    expect(afterDeletePath(folders, 'my', 't1', { tab: 'trends', flat: true })).toBe(
      '/trends/my/t2',
    );
    const one = buildTrendsSource({ mine: [item('t1', 'A')], shared: [] })!.folders();
    expect(afterDeletePath(one, 'my', 't1', { tab: 'trends', flat: true })).toBe(
      '/trends/site-load',
    );
  });
});
