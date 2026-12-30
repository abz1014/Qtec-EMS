import { describe, expect, it } from 'vitest';
import { plantOf, type PlantId } from '@/shared/api/mock/plants';
import { FIT_MIN, layoutOneLine, MEASURES, needs } from './layout';
import { twoBranch } from './testTree';

/**
 * "Fit" may show a drawing below 100 %, but the drawing itself (size, columns, width, height, spreading) is chosen
 * as if 100 % were the least. The figures are recorded with the owner's meter of 128 x 85.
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

const CHOSEN: Record<keyof typeof PLANTS, string[]> = {
  '20': [
    '358x260: s stacked 5 939x984 0',
    '800x400: s stacked 5 939x984 0',
    '1074x488: s stacked 3 1238x774 0',
    '1074x588: s stacked 3 1238x774 0',
    '1110x650: s stacked 3 1238x774 0',
    '1244x550: s stacked 3 1238x774 0',
    '1390x720: s stacked 3 1238x774 0',
    '1628x720: m beside 3 1510x675 0',
    '1628x900: m stacked 3 1352x829 0',
    '2300x1200: m stacked 2 1872x795 0',
  ],
  '30': [
    '358x260: s beside 4 1576x754 0',
    '800x400: s beside 4 1576x754 0',
    '1074x488: s beside 4 1576x754 0',
    '1074x588: s beside 4 1576x754 0',
    '1110x650: s beside 4 1576x754 0',
    '1244x550: s beside 4 1576x754 0',
    '1390x720: s beside 4 1576x754 0',
    '1628x720: s beside 4 1576x754 0',
    '1628x900: m beside 5 1552x887 0',
    '2300x1200: m stacked 3 2072x829 0',
  ],
  image: [
    '358x260: s stacked 1 917x526 0',
    '800x400: s stacked 1 917x526 0',
    '1074x488: s stacked 1 917x526 0',
    '1074x588: m stacked 1 1066x584 1066',
    '1110x650: m stacked 1 1045x584 997',
    '1244x550: s stacked 1 917x526 0',
    '1390x720: m stacked 1 1158x584 1158',
    '1628x720: l stacked 1 1491x652 0',
    '1628x900: l stacked 1 1491x652 0',
    '2300x1200: l stacked 1 1600x652 1600',
  ],
  two: [
    '358x260: s stacked 2 708x674 0',
    '800x400: s stacked 1 876x586 0',
    '1074x488: s stacked 1 876x586 0',
    '1074x588: s stacked 1 876x586 0',
    '1110x650: s stacked 1 876x586 0',
    '1244x550: s stacked 1 876x586 0',
    '1390x720: m stacked 1 900x664 0',
    '1628x720: m stacked 1 900x664 0',
    '1628x900: l stacked 1 1016x749 1356',
    '2300x1200: l stacked 1 1016x749 1600',
  ],
};

describe('the drawing chosen for a card does not follow the "Fit" that shrinks', () => {
  it.each(Object.keys(PLANTS) as (keyof typeof PLANTS)[])('%s', (plant) => {
    expect(drawn(plant)).toEqual(CHOSEN[plant]);
  });

  it('keeps 100 % as the least of the zoom steps and of the room a drawing needs', () => {
    expect(FIT_MIN).toBe(0.7);
    for (const m of Object.values(MEASURES)) expect(m.zooms[0]).toBe(1);
    const o = layoutOneLine(PLANTS['30'], { w: 1074, h: 588 });
    expect(needs(o)).toEqual({ w: o.width, h: o.height });
  });
});
