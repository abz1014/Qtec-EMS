import { describe, expect, it } from 'vitest';
import type { HierarchyNode } from '@qtech-ems/contracts';
import { layoutOneLine } from './layout';
import {
  breakerNames,
  busTitleText,
  supplyKind,
  supplyLines,
  transformerLines,
  windingsOf,
} from './labels';
import { flat, twoBranch } from './testTree';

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

  it('is delta-delta while Setup stores no windings', () => {
    expect(windingsOf(node({ kind: 'transformer' }))).toEqual({
      primary: 'delta',
      secondary: 'delta',
    });
  });
});

describe('breakerNames', () => {
  it('numbers per bus: its head breakers first, then its drops in drawing order, each once', () => {
    const names = breakerNames(layoutOneLine(twoBranch(2, 2)));
    expect([...names]).toEqual(
      ['branch:sup/x1', 'a1', 'm1-1', 'm1-2', 'branch:sup/x2', 'a2', 'm2-1', 'm2-2'].map(
        (key, i) => [key, `Q${i + 1}`],
      ),
    );
  });

  it('gives no number to a branch without a breaker', () => {
    expect([...breakerNames(layoutOneLine(flat(2)))]).toEqual([
      ['m0', 'Q1'],
      ['m1', 'Q2'],
    ]);
  });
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
