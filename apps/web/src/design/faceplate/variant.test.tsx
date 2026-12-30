// Version A (owner, 2026-12-29): six places, load icon, status outside the header, measures for the diagram
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { digitPaths, ghostPath, isNarrow, litPath, placesOf } from './digits';
import {
  COMPACT_DIGITS,
  FULL_DIGITS,
  NARROW_COMPACT_DIGITS,
  NARROW_FULL_DIGITS,
  PLATE_BOX,
  PLATE_MEASURES,
  ROW,
  STATUS_INK,
} from './look';
import { MeterFaceplateSvg, PLATE_COLOURS, type MeterFaceplateProps } from './MeterFaceplate';
import { fitStatus, outsideWidth, statusProps, type PlateAlarm, type PlateSize } from './text';

const base: Omit<MeterFaceplateProps, 'ghostId'> = {
  name: 'Spinning',
  state: 'live',
  status: 'Live',
  kw: 412.36,
  amps: 639.42,
  kwh: 2884.15,
  energyLabel: 'This shift',
  size: 'diagram',
};
const SIZES: PlateSize[] = ['full', 'diagram', 'compact'];
const draw = (over: Partial<MeterFaceplateProps> = {}) =>
  render(<MeterFaceplateSvg {...base} {...over} />).container;
const q = (c: Element, sel: string) => c.querySelector(sel);

const xs = (path: string) => [...path.matchAll(/[ML](-?[\d.]+) /g)].map((m) => Number(m[1]));
const right = (path: string) => Math.max(...xs(path));
const width = (path: string) => right(path) - Math.min(...xs(path));

describe('digit places', () => {
  it('six by default, more only when the value needs them, at most nine', () => {
    expect(['0.0', '12345.6', '-12345.6', '123456.7', '99999999.9'].map(placesOf)).toEqual([
      6, 6, 7, 7, 9,
    ]);
  });

  /** one text for each number of places, 1 to 9 */
  const TEXTS = Array.from({ length: 9 }, (_, i) => '8'.repeat(i + 1));
  /** width of one "8": the ink of the last cell */
  const cellWidth = (geom: typeof FULL_DIGITS) => width(digitPaths('8', geom, 0, 1, 1).on);

  it('the sizes are those of the picture, and narrow from seven places', () => {
    expect([FULL_DIGITS.w, FULL_DIGITS.pitch, FULL_DIGITS.right]).toEqual([26, 36, 380]);
    expect([COMPACT_DIGITS.w, COMPACT_DIGITS.pitch, COMPACT_DIGITS.right]).toEqual([24, 33, 226]);
    expect([NARROW_FULL_DIGITS.w, NARROW_FULL_DIGITS.pitch]).toEqual([22, 27.2]);
    expect([NARROW_COMPACT_DIGITS.w, NARROW_COMPACT_DIGITS.pitch]).toEqual([19, 23.6]);
    for (const n of [1, 6]) expect(isNarrow(['----', TEXTS[n - 1]!])).toBe(false);
    for (const n of [7, 8, 9]) expect(isNarrow(['1.0', TEXTS[n - 1]!])).toBe(true);
    expect(isNarrow(['-12345.6'])).toBe(true);
  });

  it.each([
    ['full', FULL_DIGITS, NARROW_FULL_DIGITS, 375, 132, 386],
    ['compact', COMPACT_DIGITS, NARROW_COMPACT_DIGITS, 221.5, 10, 230],
  ])(
    '%s: the ink ends at the same place for 1 to 9 places and stays in the dark panel',
    (_size, wide, narrow, ink, left, end) => {
      for (const text of TEXTS) {
        const geom = isNarrow([text]) ? narrow : wide;
        const all = digitPaths(text, geom, 0);
        expect(right(all.on), text).toBeCloseTo(ink, 5);
        expect(Math.min(...xs(all.on + all.off)), text).toBeGreaterThanOrEqual(left);
        expect(right(all.on + all.off), text).toBeLessThanOrEqual(end);
      }
      // the narrow digits too, at the places a narrow plate gives a short row
      for (const text of TEXTS) expect(right(digitPaths(text, narrow, 0).on)).toBeCloseTo(ink, 5);
    },
  );

  const LONG: [string, Partial<MeterFaceplateProps>][] = [
    ['power', { kw: 123456.7 }],
    ['current', { amps: 123456.7 }],
    ['energy', { kwh: 123456.7 }],
    ['a negative', { kw: -12345.6 }],
    ['eight places', { kwh: 1234567.8 }],
    ['nine places', { amps: 99999999.9 }],
  ];
  const cellsDrawn = (c: Element, row: string) => {
    const d = q(c, `[data-row="${row}"]`)!.previousElementSibling!;
    const shape = q(c, `[id="${d.getAttribute('href')!.slice(1)}"]`)!.getAttribute('d')!;
    const places = shape.split('M').length - 1;
    const first = shape.split('Z')[0]!;
    return { places: places / 7, w: Math.round(width(first) * 10) / 10 };
  };

  it.each(LONG)('one long row (%s) makes all three rows narrow', (_what, over) => {
    for (const size of ['full', 'diagram'] as PlateSize[]) {
      const c = draw({ size, ...over });
      const short = draw({ size });
      for (const row of ['p', 'i', 'e']) {
        expect(cellsDrawn(c, row).w).toBeLessThan(cellsDrawn(short, row).w);
      }
    }
  });

  it('a long current or energy leaves the compact plate wide, a long power does not', () => {
    const short = cellsDrawn(draw({ size: 'compact' }), 'p');
    const long = draw({ size: 'compact', amps: 123456.7, kwh: 123456.7 });
    expect(cellsDrawn(long, 'p')).toEqual(short);
    expect(cellsDrawn(draw({ size: 'compact', kw: 123456.7 }), 'p').w).toBeLessThan(short.w);
  });

  it.each(SIZES)(
    '%s: every unlit shape referenced is defined, and each defined one can be',
    (size) => {
      const values = [null, 0, 99999.9, -12345.6, 123456.7, 1234567.8, 99999999.9];
      const used = new Set<string>();
      let defined: string[] = [];
      for (const kw of values) {
        for (const amps of values) {
          const c = draw({ size, kw, amps });
          for (const use of c.querySelectorAll('use')) {
            const id = use.getAttribute('href')!.slice(1);
            expect(q(c, `[id="${id}"]`), id).not.toBeNull();
            used.add(id.replace(/^fp-ghost-[^-]+-/, ''));
          }
          defined = [...c.querySelectorAll('defs path')].map((p) =>
            p.id.replace(/^fp-ghost-[^-]+-/, ''),
          );
        }
      }
      const own = (ids: string[]) =>
        ids.filter((id) => id.startsWith('compact') === (size === 'compact'));
      expect(own([...used]).sort()).toEqual(own(defined).sort());
      expect(own(defined)).toHaveLength(size === 'compact' ? 4 : 5);
    },
  );

  it.each(SIZES)('%s: as many unlit digits as the value has places, in its size', (size) => {
    const compact = size === 'compact';
    for (const [kw, places] of [
      [412.4, 6],
      [99999.9, 6],
      [123456.7, 7],
      [1234567.8, 8],
      [99999999.9, 9],
    ] as const) {
      const c = draw({ size, kw });
      const id = q(c, 'use')!.getAttribute('href')!.slice(1);
      const wide = compact ? COMPACT_DIGITS : FULL_DIGITS;
      const narrow = compact ? NARROW_COMPACT_DIGITS : NARROW_FULL_DIGITS;
      const geom = places > 6 ? narrow : wide;
      expect(q(c, `[id="${id}"]`)!.getAttribute('d')).toBe(ghostPath(geom, places));
      expect(cellWidth(geom)).toBeCloseTo(geom.w, 5);
    }
  });

  it('dashes are drawn in the wide digits', () => {
    const c = draw({ kw: null, amps: null, kwh: null });
    expect(q(c, '[data-row="p"]')!.getAttribute('d')).toBe(
      litPath('----', FULL_DIGITS, ROW.first + ROW.digitInset),
    );
    expect(xs(q(c, '[data-row="p"]')!.getAttribute('d')!).length).toBe(4 * 6);
  });

  it('the cache does not mix the two sizes', () => {
    // same right edge, height, top and text: only the width differs
    const other = { ...FULL_DIGITS, w: 22, pitch: 27.2 };
    expect(litPath('88', FULL_DIGITS, 5)).toBe(digitPaths('88', FULL_DIGITS, 5).on);
    expect(litPath('88', other, 5)).toBe(digitPaths('88', other, 5).on);
    expect(litPath('88', { ...FULL_DIGITS, w: 22 }, 5)).toBe(
      digitPaths('88', { ...FULL_DIGITS, w: 22 }, 5).on,
    );
  });

  it('the digits sit inside their rows', () => {
    const c = draw();
    for (const [i, row] of ['p', 'i', 'e'].entries()) {
      const top = ROW.first + i * (ROW.height + ROW.gap) + ROW.digitInset;
      const value = { p: '412.4', i: '639.4', e: '2884.2' }[row]!;
      expect(q(c, `[data-row="${row}"]`)!.getAttribute('d')).toBe(litPath(value, FULL_DIGITS, top));
      expect(FULL_DIGITS.h + 2 * ROW.digitInset).toBe(ROW.height);
    }
  });
});

describe('load icon', () => {
  it.each(SIZES)('%s: left of the name, in the colour of the header', (size) => {
    const c = draw({ size, icon: 'pump' });
    const icon = q(c, '[data-part="icon"]')!;
    expect(icon.getAttribute('data-icon')).toBe('pump');
    expect(icon.innerHTML).toContain(PLATE_COLOURS.status);
    expect(icon.innerHTML).not.toContain('#111');
    const x = Number(/translate\((\d+)/.exec(icon.getAttribute('transform')!)![1]);
    expect(Number(q(c, '[data-part="name"]')!.getAttribute('x'))).toBeGreaterThan(x + 18);
    expect(q(draw({ size }), '[data-part="icon"]')).toBeNull();
  });

  it('gives way when the name would lose its room to it', () => {
    const c = draw({
      name: 'WWWWWWWWWWWW',
      icon: 'pump',
      statusInHeader: true,
      priority: 'high',
      status: '106%, seen +2',
    });
    expect(q(c, '[data-part="icon"]')).toBeNull();
    expect(q(c, '[data-part="name"]')!.getAttribute('x')).toBe('48');
  });

  it('never shortens the status of the header', () => {
    const lost = {
      statusInHeader: true,
      status: 'Comm lost since 28 Dec',
      statusShort: 'Comm lost',
    };
    const text = (over: Partial<MeterFaceplateProps>) =>
      q(draw({ ...lost, ...over }), '[data-part="status"]')!.textContent;
    expect(text({ icon: 'fan' })).toBe(text({}));
  });
});

describe('status outside the header', () => {
  it.each(SIZES)('%s: no status text, only the lamp; hover keeps the status', (size) => {
    const c = draw({ size, status: 'Never connected' });
    expect(q(c, '[data-part="status"]')).toBeNull();
    expect(q(c, '[data-part="lamp"]')).not.toBeNull();
    expect(q(c, 'title')!.textContent).toContain('Never connected');
  });

  const high: PlateAlarm = { message: 'Average current high', priority: 'high' };

  it('its colour follows the lamp and frame', () => {
    const colour = (input: Parameters<typeof statusProps>[0]) => statusProps(input).statusColour;
    expect(colour({ state: 'live' })).toBe(STATUS_INK.normal);
    expect(colour({ state: 'live', alarm: high })).toBe(STATUS_INK.high);
    expect(colour({ state: 'late', alarm: { ...high, priority: 'medium' } })).toBe(
      STATUS_INK.medium,
    );
    expect(colour({ state: 'live', alarm: { ...high, priority: 'low' } })).toBe(STATUS_INK.low);
    expect(colour({ state: 'lost', alarm: high })).toBe(STATUS_INK.lost);
  });

  it('its text is the first form that fits the place', () => {
    const short = 'Comm lost since 28 Dec\nComm lost';
    const full = 'Comm lost since 28 Dec 13:47';
    expect(fitStatus(full, short, 12, 400)).toBe(full);
    expect(fitStatus(full, short, 12, outsideWidth('Comm lost since 28 Dec', 12))).toBe(
      'Comm lost since 28 Dec',
    );
    expect(fitStatus(full, short, 12, 70)).toBe('Comm lost');
    expect(fitStatus('Demand above the contract limit', '', 12, 90)).toMatch(/^Demand.*…$/);
  });
});

describe('measures for the diagram', () => {
  it('are those of the drawn plate', () => {
    expect(PLATE_MEASURES.width).toBe(PLATE_BOX.diagram.width);
    expect(PLATE_MEASURES.height).toBe(PLATE_BOX.diagram.height);
    for (const size of SIZES) {
      expect(q(draw({ size }), 'svg')!.getAttribute('viewBox')).toBe(
        `0 0 ${PLATE_BOX[size].width} ${PLATE_BOX[size].height}`,
      );
    }
  });
});

describe('the width estimate of the outside status', () => {
  /** measured in Chromium 1255 on Windows 11, 11 px, weight 600: Segoe UI Semibold, Arial Bold */
  const REAL: [string, number, number][] = [
    ['Live', 19.594, 22.016],
    ['Late reading', 62.016, 65.406],
    ['Never connected', 84.703, 88.656],
    ['Screen not updating', 101.563, 106.344],
    ['Comm lost since 13:47', 110.594, 119.219],
    ['Comm lost since 28 Dec 13:47', 147.766, 157.75],
    ['Overcurrent 106%, seen +2', 133.75, 140.953],
    ['Ended, not acknowledged', 129.328, 135.688],
    ['Demand above limit', 100.938, 103.922],
    ['Power factor low', 83.875, 88.031],
    ['Average current high', 105, 110.234],
    ['Voltage L-N high (phase L1), seen +2', 182.391, 191.422],
  ];

  it.each(REAL)('%s', (status, segoe, arial) => {
    const estimate = outsideWidth(status, 11);
    for (const real of [segoe, arial]) {
      expect(estimate).toBeGreaterThanOrEqual(real);
      expect(estimate).toBeLessThanOrEqual(real * 1.15);
    }
  });
});
