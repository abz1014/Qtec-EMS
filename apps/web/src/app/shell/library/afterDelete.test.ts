import { describe, expect, it } from 'vitest';
import { afterDeletePath } from '../LibraryV2';
import type { LibFolder } from '../librarySpec';

const folders: LibFolder[] = [
  { id: 'plant-energy', name: 'Plant Energy', items: [{ id: 'summary', name: 'Plant Summary' }] },
  {
    id: 'my',
    name: 'My Dashboards',
    items: [
      { id: 'u-1', name: 'One' },
      { id: 'u-2', name: 'Two' },
    ],
  },
];

describe('afterDeletePath', () => {
  it('goes to the first other item of the same folder', () => {
    expect(afterDeletePath(folders, 'my', 'u-1')).toBe('/dashboards/my/u-2');
  });
  it('falls back to the first item of any folder when the folder empties', () => {
    const one = [folders[0]!, { ...folders[1]!, items: [folders[1]!.items[0]!] }];
    expect(afterDeletePath(one, 'my', 'u-1')).toBe('/dashboards/plant-energy/summary');
  });
  it('uses the tab and flat layout of the spec', () => {
    const flat = [
      {
        id: 'all',
        name: 'All',
        items: [
          { id: 'a', name: 'A' },
          { id: 'b', name: 'B' },
        ],
      },
    ];
    expect(afterDeletePath(flat, 'all', 'a', { tab: 'trends', flat: true })).toBe('/trends/b');
    expect(afterDeletePath([], null, 'a', { tab: 'trends', flat: true })).toBe('/trends');
  });
  it('ends at the dashboards root when nothing is left', () => {
    expect(afterDeletePath([], 'my', 'u-1')).toBe('/dashboards');
  });
});
