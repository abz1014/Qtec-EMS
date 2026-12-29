import { describe, expect, it } from 'vitest';
import { optionEqual } from './mergeOption';

// a preset chart is drawn again only when this says "different": every miss is a chart that keeps an old picture
const series = (change: Record<number, number> = {}) => ({
  series: [{ name: 's', data: Array.from({ length: 800 }, (_, i) => change[i] ?? i) }],
});
// eslint-disable-next-line no-sparse-arrays
const holed = (): unknown[] => [1, , 3];

describe('optionEqual', () => {
  it.each<[string, unknown, unknown]>([
    ['equal values in new objects', series(), series()],
    ['a list with the same hole', holed(), holed()],
    ['no value and no value', { data: [null] }, { data: [null] }],
  ])('is equal for %s', (_name, a, b) => {
    expect(optionEqual(a, b)).toBe(true);
  });

  it.each<[string, unknown, unknown]>([
    ['no value against zero', { data: [null] }, { data: [0] }],
    ['only the last item changed', [1, 2, 3], [1, 2, 4]],
    ['the last value of a long series changed', series(), series({ 799: -1 })],
    ['a middle value of a long series changed', series(), series({ 400: -1 })],
    ['a list that got longer', [1, 2], [1, 2, 3]],
    ['a list that got shorter', [1, 2, 3], [1, 2]],
    ['an added field', { yAxis: { min: 0 } }, { yAxis: { min: 0 }, limit: { value: 5 } }],
    ['a removed field', { yAxis: { min: 0 }, limit: { value: 5 } }, { yAxis: { min: 0 } }],
    ['text of the same length with other values', { data: [12, 34] }, { data: [43, 21] }],
    ['a hole that got a value', holed(), [1, 2, 3]],
    ['a value that became a hole', [1, 2, 3], holed()],
  ])('is different for %s', (_name, a, b) => {
    expect(optionEqual(a, b)).toBe(false);
  });
});
