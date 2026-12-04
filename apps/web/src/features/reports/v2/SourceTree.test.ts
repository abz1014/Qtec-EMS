import { describe, expect, it } from 'vitest';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import { hierarchyHandler } from '@/shared/api/mock/fixtures/mockup/handlers/hierarchy';
import { ask } from '@/shared/api/mock/fixtures/mockup/handlers/testUtil';
import { indexHierarchy } from '@/shared/hierarchy';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { coveredBy, toggleSource } from './SourceTree';

async function idx() {
  return indexHierarchy((await ask(hierarchyHandler, '/hierarchy'))!.body as HierarchyResponse);
}

describe('meter selection', () => {
  it('a descendant of a selected node is covered ("via parent")', async () => {
    const i = await idx();
    expect(coveredBy(i, ['area-a'], 'm02')).toBe(true);
    expect(coveredBy(i, ['area-a'], 'm04')).toBe(false);
    expect(coveredBy(i, [], 'm02')).toBe(false);
  });

  it('selecting a group drops its selected meters; clearing removes just that id', async () => {
    const i = await idx();
    expect(toggleSource(i, ['m02', 'm04'], 'area-a', true).sort()).toEqual(['area-a', 'm04']);
    expect(toggleSource(i, ['area-a', 'm04'], 'area-a', false)).toEqual(['m04']);
    // picking the site root (an ancestor of everything) leaves only the root
    expect(toggleSource(i, ['area-a', 'area-b'], 'site1', true)).toEqual(['site1']);
  });

  it('a total meter and an area beside it never both count: Main covers Alpha', () => {
    const i = indexHierarchy(testHierarchy());
    expect(coveredBy(i, ['main'], 'a')).toBe(true);
    expect(coveredBy(i, ['main'], 'm1')).toBe(true);
    expect(coveredBy(i, ['a'], 'main')).toBe(false);
    // ticking the total drops the areas already picked; an area cannot be added next to it
    expect(toggleSource(i, ['a', 'b'], 'main', true)).toEqual(['main']);
    expect(toggleSource(i, ['main'], 'a', true)).toEqual(['main']);
  });
});
