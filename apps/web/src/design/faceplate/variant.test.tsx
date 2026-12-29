// Version A (owner, 2026-12-29): six places, load icon, status outside the header, measures for the diagram
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { digitPaths, ghostPath, litPath, placesOf } from './digits';
import { COMPACT_DIGITS, FULL_DIGITS, PLATE_BOX, PLATE_MEASURES, ROW, STATUS_INK } from './look';
import { MeterFaceplateSvg, PLATE_COLOURS, type MeterFaceplateProps } from './MeterFaceplate';
import { fitStatus, statusProps, textWidth, type PlateAlarm, type PlateSize } from './text';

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

  it.each([
    ['full', FULL_DIGITS, 132, 386],
    ['compact', COMPACT_DIGITS, 10, 230],
  ])('%s: the right edge and the digit size stay, nine places fit', (_size, geom, left, end) => {
    const one = digitPaths('8', geom, 0).on;
    for (const text of ['8', '888888', '8888888', '888888888']) {
      const all = digitPaths(text, geom, 0);
      expect(right(all.on)).toBeCloseTo(right(one), 5);
      expect(width(one)).toBeCloseTo(width(digitPaths('8', geom, 0, 1, 9).on), 5);
      expect(Math.min(...xs(all.on))).toBeGreaterThanOrEqual(left);
      expect(right(all.on)).toBeLessThanOrEqual(end);
    }
    expect(width(digitPaths('8', geom, 0, 1, 6).on)).toBeCloseTo(width(one), 5);
  });

  it.each(SIZES)('%s: as many unlit digits as the value has places', (size) => {
    for (const [kw, places] of [
      [412.4, 6],
      [1234567.8, 8],
      [99999999.9, 9],
    ] as const) {
      const c = draw({ size, kw });
      const use = [...c.querySelectorAll('use')][0]!;
      const id = use.getAttribute('href')!.slice(1);
      const geom = size === 'compact' ? COMPACT_DIGITS : FULL_DIGITS;
      expect(q(c, `[id="${id}"]`)!.getAttribute('d')).toBe(ghostPath(geom, places));
    }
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
    expect(q(c, '[data-part="status"]')?.textContent ?? '').toBe('');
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
    expect(fitStatus(full, short, 12, textWidth('Comm lost since 28 Dec', 12))).toBe(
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
