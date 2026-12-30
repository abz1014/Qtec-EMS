import { describe, expect, it } from 'vitest';
import type { HierarchyNode, HierarchyResponse } from '@qtech-ems/contracts';
import { plantOf, type PlantId } from '@/shared/api/mock/plants';
import { layoutOneLine } from './layout';
import {
  breakerNames,
  busTitleText,
  NO_SUPPLY,
  supplyKind,
  supplyLines,
  transformerLines,
  windingsOf,
} from './labels';
import { flat, tree, twoBranch } from './testTree';

const node = (more: Partial<HierarchyNode> = {}): HierarchyNode => ({
  id: 'n',
  parentId: 'site',
  kind: 'supply',
  name: 'N',
  deviceId: null,
  isTotal: false,
  sortOrder: 0,
  path: '/n/',
  depth: 1,
  ...more,
});

describe('supplyLines', () => {
  it('a supply without a type is the utility; only the stored voltage is written', () => {
    expect(supplyKind(node())).toBe('utility');
    expect(supplyLines(node())).toEqual([]);
    expect(supplyLines(node({ ratingKv: 11 }))).toEqual(['11 kV']);
    expect(supplyLines(node({ ratingKv: 0.4 }))).toEqual(['0.4 kV']);
    expect(supplyLines(node({ supplyType: 'solar', ratingKva: 500 }))).toEqual([]);
  });

  it('says of a generator that neither its status nor its diesel is known', () => {
    const gen = node({ supplyType: 'generator' });
    expect(supplyKind(gen)).toBe('generator');
    expect(supplyLines(gen)).toEqual(['No status', 'Diesel unknown']);
    expect(supplyLines({ ...gen, ratingKv: 0.4 })).toEqual([
      '0.4 kV',
      'No status',
      'Diesel unknown',
    ]);
  });
});

describe('transformerLines and windingsOf', () => {
  it('writes the stored kVA with a thousands separator, and nothing without one', () => {
    expect(transformerLines(node({ kind: 'transformer', ratingKva: 1600 }))).toEqual(['1,600 kVA']);
    expect(transformerLines(node({ kind: 'transformer' }))).toEqual([]);
  });

  it('is delta-delta where Setup stores no windings', () => {
    expect(windingsOf(node({ kind: 'transformer' }))).toEqual({
      primary: 'delta',
      secondary: 'delta',
    });
  });

  it('takes each stored side alone', () => {
    const of = (more: object) => windingsOf({ ...node({ kind: 'transformer' }), ...more });
    expect(of({ secondaryWinding: 'star' })).toEqual({ primary: 'delta', secondary: 'star' });
    expect(of({ primaryWinding: 'star' })).toEqual({ primary: 'star', secondary: 'delta' });
    expect(of({ primaryWinding: 'star', secondaryWinding: 'star' })).toEqual({
      primary: 'star',
      secondary: 'star',
    });
  });
});

/** The same tree with breaker names stored on the given nodes. */
const stored = (h: HierarchyResponse, names: Record<string, string>): HierarchyResponse => ({
  ...h,
  nodes: h.nodes.map((n) => (n.id in names ? { ...n, breakerName: names[n.id] } : n)),
});
const namesOf = (h: HierarchyResponse) => Object.fromEntries(breakerNames(layoutOneLine(h)));

describe('breakerNames', () => {
  it('invents none: a plant with no stored name has no name at all', () => {
    expect(namesOf(twoBranch(2, 2))).toEqual({});
    expect(namesOf(flat(2))).toEqual({});
  });

  it("takes a main breaker's from the transformer, any other from its own node; blank is none", () => {
    const h = stored(twoBranch(2, 2), {
      x1: ' T1-CB ',
      x2: '   ',
      sup: 'not this one',
      inc1: 'nor this',
      a1: 'F1',
      'm1-1': 'F2',
    });
    expect(namesOf(h)).toEqual({ 'branch:sup/x1': 'T1-CB', a1: 'F1', 'm1-1': 'F2' });
  });

  it('takes it from the supply without a transformer, and from the site without a supply', () => {
    const supply = tree([
      { id: 'site', parent: null, kind: 'site' },
      { id: 'pv', parent: 'site', kind: 'supply' },
      { id: 'pvm', parent: 'pv', kind: 'meter', total: true },
    ]);
    expect(namesOf(stored(supply, { pv: 'PV-CB', pvm: 'no' }))).toEqual({ 'branch:pv': 'PV-CB' });
    const bare = tree([
      { id: 'site', parent: null, kind: 'site' },
      { id: 'inc', parent: 'site', kind: 'meter', total: true },
      { id: 'm', parent: 'site', kind: 'meter' },
    ]);
    expect(namesOf(stored(bare, { site: 'MAIN', inc: 'no' }))).toEqual({ 'branch:site': 'MAIN' });
  });

  it('gives a second meter marked Total none of its own', () => {
    const h = tree([
      { id: 'site', parent: null, kind: 'site' },
      { id: 'i1', parent: 'site', kind: 'meter', total: true },
      { id: 'i2', parent: 'site', kind: 'meter', total: true },
    ]);
    expect(namesOf(stored(h, { i2: 'Q9' }))).toEqual({});
  });

  it.each(['image', '20', '30'] as PlantId[])(
    'the practice plant %s names every drawn breaker Q1, Q2 ... in drawing order',
    (id) => {
      const h: HierarchyResponse = {
        siteId: 'site1',
        revision: 1,
        nodes: plantOf(id).nodes.map((n, i) => ({
          ...n,
          parentId: n.parentId ?? null,
          deviceId: n.deviceId ?? null,
          isTotal: n.isTotal ?? false,
          sortOrder: i,
          path: `/${n.id}/`,
          depth: 0,
        })),
        unassigned: [],
        retired: [],
      };
      const o = layoutOneLine(h);
      const drawn = o.groups.flatMap((g) => [
        ...g.branches.filter((b) => b.head.breaker).map((b) => `branch:${b.key}`),
        ...g.items.map((it) => it.id),
      ]);
      expect([...breakerNames(o)]).toEqual(drawn.map((key, i) => [key, `Q${i + 1}`]));
    },
  );
});

describe('busTitleText', () => {
  it('calls a main bus under 1000 V an LV bus', () => {
    expect(busTitleText(396, null)).toBe('Main LV bus, 396 V');
    expect(busTitleText(999, null)).toBe('Main LV bus, 999 V');
    expect(busTitleText(1000, null)).toBe('Main bus, 1,000 V');
    expect(busTitleText(11000, null)).toBe('Main bus, 11,000 V');
  });

  it('shows dashes for an unknown voltage, never 0', () => {
    expect(busTitleText(null, null)).toBe('Main bus, — V');
    expect(busTitleText(null, 'Transformer 1')).toBe('Transformer 1 bus, — V');
  });

  it('names the bus after its transformer where there are several, without "LV"', () => {
    expect(busTitleText(396, 'Transformer 1')).toBe('Transformer 1 bus, 396 V');
  });
});

describe('busTitleText of the loose meters beside other buses', () => {
  it('says that their supply is not set, with the voltage or a dash', () => {
    expect(busTitleText(396, NO_SUPPLY)).toBe('Supply not set, 396 V');
    expect(busTitleText(11000, NO_SUPPLY)).toBe('Supply not set, 11,000 V');
    expect(busTitleText(null, NO_SUPPLY)).toBe('Supply not set, — V');
  });
});
