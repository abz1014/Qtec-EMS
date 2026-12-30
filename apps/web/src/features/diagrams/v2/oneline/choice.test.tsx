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
import { flat, twoBranch } from './testTree';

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

describe('a drawing that is spread over the card', () => {
  // cards where spreading this plant would make "Fit" show it smaller than it is shown unspread
  it.each([
    ['the owner’s picture', practice('image'), { w: 1000, h: 600 }],
    ['one meter', flat(1), { w: 300, h: 500 }],
  ])('is not taken when it would be shown smaller: %s', (_what, h, card) => {
    const o = layoutOneLine(h, card);
    const unspread = arrangeOneLine(h, o.choice, card.h);
    expect(shownAt(unspread, card)).toBeGreaterThan(1);
    expect(shownAt(o, card)).toBeGreaterThanOrEqual(1);
  });
});

/** The choices while a card takes turns between two sizes, each redraw given the choice on screen. */
function turns(h: HierarchyResponse, a: Card, b: Card): string[] {
  const run = (asPage: boolean) => {
    let previous: OneLineModel | null = null;
    return Array.from({ length: 8 }, (_, i) => {
      // the page says how wide the drawing on screen is spread, for a card that has hardly changed
      const keep = asPage ? (previous?.wide ?? null) : undefined;
      previous = layoutOneLine(h, i % 2 ? b : a, previous?.choice ?? null, keep);
      return key(previous.choice);
    });
  };
  const bare = run(false);
  expect(run(true), 'as the page calls it').toEqual(bare);
  return bare;
}

describe('a card that has moved by more than a scroll bar', () => {
  const h = practice('30');
  // 30 meters in the library-open card of a 1000 x 700 window, then of a 1366 x 650 one
  const narrow = layoutOneLine(h, { w: 708, h: 520 }).choice;
  const card = { w: 1074, h: 470 };

  it('takes what a fresh opening takes, where nothing fits at 100 %', () => {
    const fresh = key(layoutOneLine(h, card).choice);
    expect(fresh).not.toBe(key(narrow));
    expect(key(layoutOneLine(h, card, narrow, null).choice)).toBe(fresh);
    // hardly changed: the one on screen stays, being no wider
    expect(key(layoutOneLine(h, card, narrow, 0).choice)).toBe(key(narrow));
    expect(key(layoutOneLine(h, card, narrow).choice)).toBe(key(narrow));
  });

  it('keeps its memory where the plant fits at 100 %', () => {
    const large = { w: 2300, h: 1300 };
    for (const size of ['m', 's'] as const) {
      const previous: Choice = { size, head: 'stacked', rows: 3 };
      expect(key(layoutOneLine(h, large, previous, null).choice)).toBe(
        key(layoutOneLine(h, large, previous, 0).choice),
      );
    }
  });

  // `null` says "moved": no drawing may give it as its own width
  it.each(PLANTS)('%s meters: every arrangement has a width spread over, a number', (_n, plant) => {
    for (const o of all(plant, card)) expect(typeof o.wide).toBe('number');
    for (const c of [{ w: 708, h: 520 }, card, { w: 1574, h: 891 }, { w: 2300, h: 1300 }]) {
      const o = layoutOneLine(plant, c);
      expect(typeof o.wide).toBe('number');
      expect(typeof layoutOneLine(plant, c, o.choice, o.wide).wide).toBe('number');
    }
  });
});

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

/** Cards around the sizes of the owner's screens. */
const CARDS: Card[] = [
  { w: 984, h: 536 },
  { w: 1014, h: 616 },
  { w: 1070, h: 584 },
  { w: 1070, h: 620 },
  { w: 1104, h: 716 },
  { w: 1190, h: 541 },
  { w: 1254, h: 576 },
  { w: 1374, h: 711 },
];

describe('the arrangement on screen that "Fit" cannot show whole', () => {
  it.each(PLANTS)('%s meters: does not stay where the largest one can be shown whole', (_n, h) => {
    for (const card of CARDS) {
      if (shownAt(layoutOneLine(h, card), card) < FIT_MIN) continue;
      for (const size of ['l', 'm', 's'] as const)
        for (const head of ['stacked', 'beside'] as const)
          for (let rows = 0; rows <= 9; rows += 1) {
            const o = layoutOneLine(h, card, { size, head, rows });
            const what = `${card.w}x${card.h} from ${size} ${head} ${rows}`;
            expect(shownAt(o, card), what).toBeGreaterThanOrEqual(FIT_MIN);
          }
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

describe('the arrangement on screen where no arrangement can be shown whole', () => {
  /** The diagram area with the library open, in windows of these sizes. */
  const windows: Card[] = [
    { w: 988, h: 540 },
    { w: 1018, h: 620 },
    { w: 1074, h: 470 },
    { w: 1108, h: 720 },
    { w: 1244, h: 550 },
    { w: 1308, h: 580 },
    { w: 1428, h: 720 },
    { w: 1628, h: 900 },
  ];

  it('does not stick out to the right after another window size, 30 meters at 1366 x 768', () => {
    const card = { w: 1074, h: 588 };
    const h = PLANTS[2]![1];
    for (const from of windows) {
      const o = layoutOneLine(h, card, layoutOneLine(h, from).choice);
      expect(o.width * FIT_MIN, `from ${from.w}x${from.h}`).toBeLessThanOrEqual(card.w);
    }
  });

  it.each(PLANTS)(
    '%s meters: comes to rest with a scroll bar coming and going',
    async (_n, h) => {
      // a coarse grid, and the cards where a choice once took turns that the grid does not meet
      const cards: Card[] = [
        { w: 550, h: 300 },
        { w: 650, h: 325 },
        { w: 725, h: 300 },
        { w: 825, h: 300 },
        { w: 900, h: 325 },
      ];
      for (let w = 500; w <= 1700; w += 100)
        for (let height = 300; height <= 800; height += 100) cards.push({ w, h: height });
      for (const card of cards) {
        await breathe();
        const { w, h: height } = card;
        if (shownAt(layoutOneLine(h, card), card) >= FIT_MIN) continue;
        for (const other of [
          { w: w - BAR, h: height },
          { w: w + BAR, h: height },
          { w, h: height - BAR },
          { w, h: height + BAR },
          { w: w - BAR, h: height - BAR },
        ]) {
          const seen = turns(h, card, other);
          expect(new Set(seen.slice(2)).size, `${w}x${height} ${other.w}x${other.h}`).toBe(1);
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
