import { describe, expect, it } from 'vitest';
import { plantOf, type PlantId } from '@/shared/api/mock/plants';
import { FIT_MIN, layoutOneLine, MEASURES, needs } from './layout';
import { twoBranch } from './testTree';

/**
 * "Fit" may show a drawing below 100 %, but the drawing itself (size, columns, width, height, spreading) is chosen
 * as if 100 % were the least. The figures were read from the layout before "Fit" could shrink.
 */
const practice = (id: PlantId) => ({
  siteId: 's',
  revision: 1,
  nodes: plantOf(id).nodes.map((n, i) => ({ ...n, sortOrder: i, path: '/', depth: 0 })),
  unassigned: [],
  retired: [],
});

const PLANTS = {
  image: practice('image'),
  '20': practice('20'),
  '30': practice('30'),
  two: twoBranch(2, 3),
};
const CARDS = [
  [358, 260],
  [800, 400],
  [1074, 488],
  [1074, 588],
  [1110, 650],
  [1244, 550],
  [1390, 720],
  [1628, 720],
  [1628, 900],
  [2300, 1200],
] as const;

const drawn = (plant: keyof typeof PLANTS) =>
  CARDS.map(([w, h]) => {
    const o = layoutOneLine(PLANTS[plant], { w, h });
    const c = o.choice;
    return `${w}x${h}: ${c.size} ${c.head} ${c.rows} ${o.width}x${o.height} ${o.wide}`;
  });

/** Read from the layout before "Fit" could shrink (10f81fe5). */
const BEFORE: Record<keyof typeof PLANTS, string[]> = {
  '20': [
    '358x260: s stacked 5 939x954 0',
    '800x400: s stacked 5 939x954 0',
    '1074x488: s stacked 3 1238x754 0',
    '1074x588: s stacked 3 1238x754 0',
    '1110x650: s stacked 3 1238x754 0',
    '1244x550: s stacked 3 1238x754 0',
    '1390x720: s stacked 3 1238x754 0',
    '1628x720: m beside 3 1510x660 0',
    '1628x900: m stacked 3 1352x809 0',
    '2300x1200: m stacked 2 1872x780 0',
  ],
  '30': [
    '358x260: s beside 5 1471x834 0',
    '800x400: s beside 5 1471x834 0',
    '1074x488: s beside 5 1471x834 0',
    '1074x588: s beside 5 1471x834 0',
    '1110x650: s beside 5 1471x834 0',
    '1244x550: s beside 5 1471x834 0',
    '1390x720: s beside 5 1471x834 0',
    '1628x720: s beside 4 1576x734 0',
    '1628x900: m beside 5 1552x862 0',
    '2300x1200: m stacked 3 2072x809 0',
  ],
  image: [
    '358x260: s stacked 1 917x516 0',
    '800x400: s stacked 1 917x516 0',
    '1074x488: s stacked 1 917x516 0',
    '1074x588: m stacked 1 1048x574 1048',
    '1110x650: m stacked 1 1045x574 980',
    '1244x550: s stacked 1 917x516 0',
    '1390x720: m stacked 1 1158x574 1158',
    '1628x720: l stacked 1 1491x642 0',
    '1628x900: l stacked 1 1491x642 0',
    '2300x1200: l stacked 1 1600x642 1600',
  ],
  two: [
    '358x260: s stacked 2 708x659 0',
    '800x400: s stacked 1 876x576 0',
    '1074x488: s stacked 1 876x576 0',
    '1074x588: s stacked 1 876x576 0',
    '1110x650: s stacked 1 876x576 0',
    '1244x550: s stacked 1 876x576 0',
    '1390x720: m stacked 1 900x654 0',
    '1628x720: m stacked 1 900x654 0',
    '1628x900: l stacked 1 1016x739 1356',
    '2300x1200: l stacked 1 1016x739 1600',
  ],
};

describe('the drawing chosen for a card is the one from before "Fit" could shrink', () => {
  it.each(Object.keys(PLANTS) as (keyof typeof PLANTS)[])('%s', (plant) => {
    expect(drawn(plant)).toEqual(BEFORE[plant]);
  });

  it('keeps 100 % as the least of the zoom steps and of the room a drawing needs', () => {
    expect(FIT_MIN).toBe(0.7);
    for (const m of Object.values(MEASURES)) expect(m.zooms[0]).toBe(1);
    const o = layoutOneLine(PLANTS['30'], { w: 1074, h: 588 });
    expect(needs(o)).toEqual({ w: o.width, h: o.height });
  });
});
