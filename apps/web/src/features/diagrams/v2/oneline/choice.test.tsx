import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import { plantOf, type PlantId } from '@/shared/api/mock/plants';
import {
  arrangeOneLine,
  FIT_MIN,
  layoutOneLine,
  shownAt,
  type Card,
  type Choice,
  type OneLineModel,
} from './layout';
import { OneLine } from './OneLine';
import { twoBranch } from './testTree';

const practice = (id: PlantId): HierarchyResponse => ({
  siteId: 's',
  revision: 1,
  nodes: plantOf(id).nodes.map((n, i) => ({ ...n, sortOrder: i, path: '/', depth: 0 })),
  unassigned: [],
  retired: [],
});

/** 7, 20 and 30 meters as the practice plants have them, 50 and 100 loads under two transformers. */
const PLANTS: [string, HierarchyResponse][] = [
  ['7', practice('image')],
  ['20', practice('20')],
  ['30', practice('30')],
  ['50', twoBranch(2, 25)],
  ['100', twoBranch(2, 50)],
];

/** What a card that gets or loses a scroll bar changes by. */
const BAR = 15;

const key = (c: Choice) => `${c.size} ${c.head} ${c.rows}`;

/** Every arrangement there is, the largest row counts included. */
const all = (h: HierarchyResponse, card: Card): OneLineModel[] =>
  (['l', 'm', 's'] as const).flatMap((size) =>
    (['stacked', 'beside'] as const).flatMap((head) =>
      Array.from({ length: 26 }, (_, rows) => arrangeOneLine(h, { size, head, rows }, card.h)),
    ),
  );

/** A turn of the event loop: these tests compute without one, and the runner's own messages wait until they give way. */
const breathe = () => new Promise<void>((done) => setTimeout(done));
afterEach(breathe);

describe('the arrangement where the plant does not fit at 100 %', () => {
  it.each(PLANTS)('%s meters: no arrangement is shown larger', (_n, h) => {
    for (const card of [
      { w: 1070, h: 584 },
      { w: 1104, h: 716 },
      { w: 1190, h: 541 },
      { w: 800, h: 700 },
    ]) {
      const o = layoutOneLine(h, card);
      const best = Math.max(...all(h, card).map((a) => shownAt(a, card)));
      expect(shownAt(o, card), `${card.w}x${card.h}`).toBeGreaterThanOrEqual(Math.min(1, best));
    }
  });
});

/** The choices while a card takes turns between two sizes, each redraw given the choice on screen. */
function turns(h: HierarchyResponse, a: Card, b: Card): string[] {
  let previous: Choice | null = null;
  return Array.from({ length: 8 }, (_, i) => {
    previous = layoutOneLine(h, i % 2 ? b : a, previous).choice;
    return key(previous);
  });
}

describe('a card that changes by a scroll bar with each redraw', () => {
  it.each(PLANTS)(
    '%s meters: the choice comes to rest, over a range of cards',
    (_n, h) => {
      for (let w = 900; w <= 1700; w += 100)
        for (let height = 500; height <= 900; height += 100) {
          const card = { w, h: height };
          for (const other of [
            { w: w - BAR, h: height },
            { w: w + BAR, h: height },
            { w, h: height - BAR },
            { w, h: height + BAR },
          ]) {
            const seen = turns(h, card, other);
            expect(new Set(seen.slice(2)).size, `${w}x${height} ${other.w}x${other.h}`).toBe(1);
          }
        }
    },
    60_000,
  );

  it.each(PLANTS)('%s meters: at rest around the card where 100 %% just fits', (_n, h) => {
    const o = layoutOneLine(h, { w: 1574, h: 891 });
    for (const d of [-BAR, -1, 0, 1, BAR]) {
      const card = { w: o.width + d, h: o.height + d };
      for (const other of [
        { w: card.w - BAR, h: card.h },
        { w: card.w, h: card.h - BAR },
      ])
        expect(new Set(turns(h, card, other).slice(2)).size, `${d}`).toBe(1);
    }
  });

  it.each(PLANTS.slice(1))('%s meters: at rest around a change of column count', (_n, h) => {
    const rows = (w: number) => layoutOneLine(h, { w, h: 600 }).choice.rows;
    const borders: number[] = [];
    for (let w = 500; w < 2600; w += 5) if (rows(w) !== rows(w + 5)) borders.push(w);
    expect(borders.length).toBeGreaterThan(0);
    for (const w of borders)
      for (const d of [-BAR, -5, 0, 5, BAR]) {
        const card = { w: w + d, h: 600 };
        const seen = turns(h, card, { w: card.w + BAR, h: 600 });
        expect(new Set(seen.slice(2)).size, `${card.w}`).toBe(1);
      }
  });
});

/** A card for each window size the owner's screens have, the library open. */
const WINDOWS: [string, Card][] = [
  ['1280x720', { w: 984, h: 536 }],
  ['1310x800', { w: 1014, h: 616 }],
  ['1366x650', { w: 1070, h: 466 }],
  ['1400x900', { w: 1104, h: 716 }],
  ['1536x730', { w: 1190, h: 541 }],
  ['1600x760', { w: 1254, h: 576 }],
  ['1720x900', { w: 1374, h: 711 }],
  ['1920x1080', { w: 1574, h: 891 }],
];

describe('the arrangement on screen that "Fit" cannot show whole', () => {
  it.each(WINDOWS)('30 meters at 1366x768 from %s: no bar', (_n, from) => {
    const h = practice('30');
    const card = { w: 1070, h: 584 };
    const previous = layoutOneLine(h, from).choice;
    expect(shownAt(layoutOneLine(h, card, previous), card)).toBeGreaterThanOrEqual(FIT_MIN);
  });

  it('30 meters at 1366x768: no bar, whatever arrangement was on screen', () => {
    const h = practice('30');
    const card = { w: 1070, h: 584 };
    for (const size of ['l', 'm', 's'] as const)
      for (const head of ['stacked', 'beside'] as const)
        for (let rows = 0; rows <= 9; rows += 1) {
          const o = layoutOneLine(h, card, { size, head, rows });
          expect(shownAt(o, card), `${size} ${head} ${rows}`).toBeGreaterThanOrEqual(FIT_MIN);
        }
  });

  /** The cards, one side fixed, on either side of which the largest arrangement passes `FIT_MIN`. */
  const borders = (h: HierarchyResponse, at: (n: number) => Card) => {
    const whole = (n: number) => shownAt(layoutOneLine(h, at(n)), at(n)) >= FIT_MIN;
    const found: number[] = [];
    // in steps, then halved down to the pixel where it passes
    for (let n = 300; n < 1600; n += 20) {
      let [low, high] = [n, n + 20];
      if (whole(low) === whole(high)) continue;
      while (high - low > 1) {
        const mid = (low + high) >> 1;
        if (whole(mid) === whole(low)) low = mid;
        else high = mid;
      }
      found.push(high);
    }
    return found;
  };

  it.each(PLANTS)(
    '%s meters: at rest around that border, with a scroll bar coming and going',
    async (_n, h) => {
      for (const [fixed, at] of [
        ['w', (n: number) => ({ w: 1070, h: n })],
        ['w', (n: number) => ({ w: 1574, h: n })],
        ['h', (n: number) => ({ w: n, h: 584 })],
        ['h', (n: number) => ({ w: n, h: 891 })],
      ] as const)
        for (const border of borders(h, at)) {
          await breathe();
          for (const d of [-BAR, -8, -1, 0, 1, 8, BAR]) {
            const card = at(border + d);
            for (const other of [
              { w: card.w - BAR, h: card.h },
              { w: card.w + BAR, h: card.h },
              { w: card.w, h: card.h - BAR },
              { w: card.w, h: card.h + BAR },
            ]) {
              const seen = turns(h, card, other);
              const what = `${fixed} ${card.w}x${card.h} ${other.w}x${other.h}`;
              expect(new Set(seen.slice(2)).size, what).toBe(1);
            }
          }
        }
    },
    60_000,
  );
});

describe('the drawing on the page, in a card that changes by a scroll bar with each redraw', () => {
  let card: Card = { w: 0, h: 0 };
  let other: Card = { w: 0, h: 0 };
  let now = 0;
  let resize = () => undefined as void;

  const stub = () => {
    const side = (of: 'w' | 'h') =>
      function (this: HTMLElement) {
        if (!this.classList.contains('dg-area')) return 0;
        return (now % 2 ? other : card)[of] + 4;
      };
    for (const [name, of] of [
      ['offsetWidth', 'w'],
      ['clientWidth', 'w'],
      ['offsetHeight', 'h'],
      ['clientHeight', 'h'],
    ] as const)
      vi.spyOn(HTMLElement.prototype, name, 'get').mockImplementation(side(of));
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
    now = 0;
  });

  /** The columns on screen, redraw after redraw: the drawing's own size, not the size it is shown at. */
  const settle = (h: HierarchyResponse) => {
    const { unmount } = render(
      <OneLine
        model={layoutOneLine(h)}
        live={new Map()}
        badges={new Map()}
        tempC={null}
        names={new Map()}
        voltageAlarms={[]}
        now={0}
        onOpen={() => undefined}
      />,
    );
    const seen = Array.from({ length: 8 }, () => {
      now += 1;
      act(() => resize());
      return document.querySelector('.dg-svg > svg')!.getAttribute('viewBox')!;
    });
    unmount();
    return seen.slice(2);
  };

  it.each(PLANTS.slice(1, 3))('%s meters: around "just fits" and a column count', (_n, h) => {
    stub();
    const fits = layoutOneLine(h, { w: 1574, h: 891 });
    const rows = (w: number) => layoutOneLine(h, { w, h: 600 }).choice.rows;
    let border = 500;
    while (border < 2600 && rows(border) === rows(border + 5)) border += 5;
    expect(border).toBeLessThan(2600);
    for (const c of [
      { w: fits.width, h: fits.height },
      { w: border, h: 600 },
    ])
      for (const o of [
        { w: c.w - BAR, h: c.h },
        { w: c.w, h: c.h - BAR },
      ]) {
        card = c;
        other = o;
        expect(new Set(settle(h)).size, `${c.w}x${c.h} ${o.w}x${o.h}`).toBe(1);
      }
  });
});
