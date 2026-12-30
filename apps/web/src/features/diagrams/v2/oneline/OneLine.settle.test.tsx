import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { layoutOneLine, SPARE } from './layout';
import { OneLine } from './OneLine';
import { plantOf } from '@/shared/api/mock/plants';

/** The owner's picture: one row of branches, the size that is spread over the card's width. */
const plant = {
  siteId: 's',
  revision: 1,
  nodes: plantOf('image').nodes.map((n, i) => ({ ...n, sortOrder: i, path: '/', depth: 0 })),
  unassigned: [],
  retired: [],
};

const element = () => (
  <OneLine
    model={layoutOneLine(plant)}
    live={new Map()}
    badges={new Map()}
    tempC={null}
    names={new Map()}
    voltageAlarms={[]}
    now={0}
    onOpen={() => undefined}
  />
);

describe('a card whose width depends on the drawing', () => {
  const CARD = { w: 1800, h: 891 };
  const BAR = 15;
  let card = { ...CARD };
  let resize = () => undefined as void;
  const drawing = () => document.querySelector('.dg-svg > svg');

  /**
   * As on the page when something around the card gets a scroll bar for a large drawing: the card is `BAR` narrower
   * while the drawing is wider than `over` px.
   */
  const stub = (over: () => number, side: 'width' | 'height' = 'width') => {
    const bar = (of: typeof side) =>
      of === side && Number(drawing()?.getAttribute(side) ?? 0) > over() ? BAR : 0;
    const width = function (this: HTMLElement) {
      return this.classList.contains('dg-area') ? card.w - bar('width') + 4 : 0;
    };
    const height = function (this: HTMLElement) {
      return this.classList.contains('dg-area') ? card.h - bar('height') + 4 : 0;
    };
    for (const [key, get] of [
      ['offsetWidth', width],
      ['clientWidth', width],
      ['offsetHeight', height],
      ['clientHeight', height],
    ] as const)
      vi.spyOn(HTMLElement.prototype, key, 'get').mockImplementation(get);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          resize = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
  };
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    card = { ...CARD };
  });

  /** Lets the card report its size until the drawing has had every chance to change; the drawings seen. */
  const settle = () => {
    const seen: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      act(() => resize());
      seen.push(`${drawing()!.getAttribute('viewBox')} ${drawing()!.getAttribute('width')}`);
    }
    return seen;
  };

  it('settles on one drawing that fits', () => {
    stub(() => card.w - 12);
    render(element());
    const seen = settle();
    expect(drawing()!.getAttribute('data-plate')).toBe('l');
    expect(new Set(seen.slice(1)).size).toBe(1);
    const area = document.querySelector<HTMLElement>('.dg-area')!;
    expect(Number(drawing()!.getAttribute('width'))).toBeLessThanOrEqual(area.clientWidth);
  });

  // cards too small for the plant at 100 %: the drawing is shrunk by their width, or by their height
  it.each([
    ['width', { w: 800, h: 891 }],
    ['height', { w: 1800, h: 360 }],
  ] as const)('settles on one shrunk drawing, a bar coming by its %s', (side, small) => {
    card = { ...small };
    const full = side === 'width' ? small.w : small.h;
    stub(() => full - 12, side);
    render(element());
    const seen = settle();
    const [, , units] = drawing()!.getAttribute('viewBox')!.split(' ').map(Number);
    expect(Number(drawing()!.getAttribute('width')) / units!).toBeLessThan(1);
    expect(new Set(seen.slice(1)).size).toBe(1);
    expect(Number(drawing()!.getAttribute(side))).toBeLessThanOrEqual(full);
  });

  it('keeps the spread while the width changes by a scroll bar, and follows a larger change', () => {
    stub(() => Infinity);
    render(element());
    const at = () => drawing()!.getAttribute('viewBox');
    const first = at();
    card = { ...CARD, w: CARD.w + BAR };
    expect(new Set(settle().map(() => at()))).toEqual(new Set([first]));
    card = { ...CARD, w: CARD.w - 200 };
    settle();
    expect(at()).not.toBe(first);
    expect(SPARE).toBeGreaterThan(BAR);
  });
});
