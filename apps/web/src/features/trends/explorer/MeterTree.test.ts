import { describe, expect, it } from 'vitest';
import { buildTreeItems } from '@/shared/hierarchy/treeItems';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { applyPick, trendsTreeItems } from './MeterTree';

describe('applyPick: the site node is exclusive', () => {
  it('picking the site replaces everything; picking a meter while the site is selected leaves the site', () => {
    expect(applyPick(['m1', 'm2'], ['m1', 'm2', 's'], 's')).toEqual(['s']);
    expect(applyPick(['s'], ['s', 'm1'], 's')).toEqual(['m1']);
  });
  it('other picks add and remove one item', () => {
    expect(applyPick(['m1'], ['m1', 'm2'], 's')).toEqual(['m1', 'm2']);
    expect(applyPick(['m1', 'm2'], ['m1'], 's')).toEqual(['m1']);
    expect(applyPick([], ['m1'], null)).toEqual(['m1']);
  });
});

describe('trendsTreeItems: the Retired filter', () => {
  const items = buildTreeItems(testHierarchy());
  const flat = (list: ReturnType<typeof buildTreeItems>): ReturnType<typeof buildTreeItems> =>
    list.flatMap((i) => [i, ...flat(i.children)]);
  it('off: no retired meter and no Retired group', () => {
    const out = flat(trendsTreeItems(items, false));
    expect(out.some((i) => i.retired)).toBe(false);
    expect(out.some((i) => i.key === 'group:retired')).toBe(false);
    expect(out.some((i) => i.label === 'Meter One')).toBe(true);
  });
  it('on: retired meters are listed but cannot be selected (no selection id)', () => {
    const out = flat(trendsTreeItems(items, true));
    const retired = out.filter((i) => i.retired);
    expect(retired.length).toBeGreaterThan(0);
    expect(retired.every((i) => i.selId === null)).toBe(true);
    expect(out.some((i) => i.key === 'group:retired')).toBe(true);
  });
});
