import { act, fireEvent, render, screen } from '@testing-library/react';
import { Profiler, startTransition } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { plantOf, type PlantId } from '@/shared/api/mock/plants';
import { breakerNames } from './labels';
import { layoutOneLine } from './layout';
import { OneLine } from './OneLine';

const practice = (id: PlantId) => ({
  siteId: 's',
  revision: 1,
  nodes: plantOf(id).nodes.map((n, i) => ({ ...n, sortOrder: i, path: '/', depth: 0 })),
  unassigned: [],
  retired: [],
});

// counted: it is worked out once for each drawing object
vi.mock('./labels', async (original) => {
  const real = await original<typeof import('./labels')>();
  return { ...real, breakerNames: vi.fn(real.breakerNames) };
});

/** The card as jsdom cannot give it, and the observer called by hand. */
let card = { w: 0, h: 0 };
/** What the area's own scroll bars take of its room, inside the card. */
let bars: () => number = () => 0;
let resize = () => undefined as void;
/** How often an observer was set up. */
let watches = 0;
const stub = () => {
  for (const [name, of, inner] of [
    ['offsetWidth', 'w', false],
    ['clientWidth', 'w', true],
    ['offsetHeight', 'h', false],
    ['clientHeight', 'h', true],
  ] as const)
    vi.spyOn(HTMLElement.prototype, name, 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('dg-area') ? card[of] + 4 - (inner ? bars() : 0) : 0;
    });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        watches += 1;
        resize = cb;
      }
      observe() {}
      disconnect() {}
    },
  );
};

const models = new Map<PlantId, ReturnType<typeof layoutOneLine>>();
/** One model per plant, as the page keeps it between its draws. */
const modelOf = (id: PlantId) => {
  if (!models.has(id)) models.set(id, layoutOneLine(practice(id)));
  return models.get(id)!;
};
function Diagram({ id }: { id: PlantId }) {
  return (
    <OneLine
      model={modelOf(id)}
      live={new Map()}
      badges={new Map()}
      tempC={null}
      names={new Map()}
      voltageAlarms={[]}
      now={0}
      onOpen={() => undefined}
    />
  );
}
const show = (id: PlantId) => render(<Diagram id={id} />);

/**
 * A report of the observer as the browser has it: of a lower priority than a click. Inside `act` a plain call gets the
 * priority of a click, so it is marked as a transition, the one lower priority a test can give.
 */
const report = () => act(() => startTransition(() => resize()));
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const viewBox = () => document.querySelector('.dg-svg > svg')!.getAttribute('viewBox');
const widthOf = () => document.querySelector('.dg-svg > svg')!.getAttribute('width');

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  bars = () => 0;
});

const LARGE = { w: 1574, h: 891 };
const SMALL = { w: 1070, h: 584 };
const HISTORIES = [[], ['100%'], ['Zoom in'], ['100%', 'Zoom in', 'Zoom in'], ['Zoom out']];

/**
 * React error 185. A report of the observer that changes nothing is kept by React as an update of a low priority,
 * which the next click's drawing passes over. Every update after it is then worked out again with each drawing: an
 * updater that builds an object gave a new one each time, and the effect that followed the drawing measured again,
 * without end.
 */
describe('"Fit" after reports of the observer that changed nothing', () => {
  it.each(['image', '20', '30'] as const)('%s: ends, after every history of the zoom', (id) => {
    for (const history of HISTORIES) {
      const name = history.join(' ') || 'no zoom';
      card = { ...LARGE };
      stub();
      const { unmount } = show(id);
      history.forEach(press);
      // the window changes; the observer reports it, then the same again
      card = { ...SMALL };
      for (let i = 0; i < 4; i += 1) report();
      // a bar leaves the card as "Fit" draws: its own measuring finds a card the observer has not reported yet
      card = { w: SMALL.w - 15, h: SMALL.h };
      expect(() => press('Fit'), name).not.toThrow();
      // without a chosen zoom "Fit" measures nothing, so this can be the first report of the narrower card, which
      // the drawing follows: it has to fit. From then on the card with and without the bar gives one drawing
      act(() => resize());
      const drawn = viewBox();
      for (const w of [SMALL.w, SMALL.w - 15, SMALL.w, SMALL.w - 15]) {
        card = { w, h: SMALL.h };
        act(() => resize());
        expect(viewBox(), `${name}: ${w}`).toBe(drawn);
      }
      unmount();
    }
  });
});

describe('a card that changes by a scroll bar’s size again and again', () => {
  // two cards in turns, each larger than the other in one direction: the hold rule of `keepRoom` takes both
  const low = { w: 1070, h: 572 };
  const narrow = { w: 1064, h: 584 };
  const at = (c: { w: number; h: number }) => {
    card = { ...c };
    report();
    return widthOf();
  };
  const turns = (n: number) => Array.from({ length: n }, (_, i) => at(i % 2 ? narrow : low));

  it('follows a few turns, then keeps the drawing until a larger change or a change from outside', () => {
    card = { w: 1070, h: 584 };
    stub();
    const { unmount } = show('20');
    const seen = turns(20);
    expect(seen[0]).not.toBe(seen[1]);
    expect(new Set(seen.slice(8)).size).toBe(1);
    const held = seen.at(-1);
    // more than a bar from the card drawn for
    expect(at({ w: 1070, h: 520 })).not.toBe(held);
    turns(20);
    // another window size, and the library panel closed
    for (const outside of [
      () => vi.stubGlobal('innerHeight', window.innerHeight - 40),
      () => document.body.classList.add('lib-collapsed'),
    ]) {
      turns(20);
      const before = widthOf();
      outside();
      expect([at(low), at(narrow)]).toContain(before);
      expect(new Set([at(low), at(narrow)]).size).toBe(2);
    }
    document.body.classList.remove('lib-collapsed');
    unmount();
  });

  // at 100 % or more the scale follows the room that "Fit" measures, which has to be held with the drawing
  it('keeps the scale too, of a drawing shown at 100 % or more', () => {
    const lower = { w: 1200, h: 688 };
    const narrower = { w: 1194, h: 700 };
    card = { w: 1200, h: 700 };
    stub();
    show('image');
    const seen = Array.from({ length: 20 }, (_, i) => at(i % 2 ? narrower : lower));
    const units = Number(viewBox()!.split(' ')[2]);
    expect(Number(seen.at(-1)) / units).toBeGreaterThanOrEqual(1);
    expect(new Set(seen.slice(8)).size).toBe(1);
  });

  it('follows a card that moves on in small steps to its end, as the library panel does', () => {
    card = { w: 1070, h: 584 };
    stub();
    show('20');
    // narrower too: a drawing that fills the card's width alone would not change with its height
    const seen = Array.from({ length: 6 }, (_, i) => at({ w: 1070 - 8 * i, h: 584 - 8 * i }));
    expect(new Set(seen).size).toBe(6);
  });
});

/*
 * The state is given finished values. A function that builds one gives a new object each time React works it out:
 * that shows as a drawing for a report that changed nothing, and as a second drawing object where React works the
 * update out again, after a click's drawing has passed it over.
 */
describe('the measuring gives the state finished values', () => {
  it('draws nothing for a report of the card that changes nothing', () => {
    card = { ...LARGE };
    stub();
    const drawn = vi.fn();
    render(
      <Profiler id="one-line" onRender={drawn}>
        <Diagram id="image" />
      </Profiler>,
    );
    // React may draw once more before it sees that nothing changed
    report();
    report();
    drawn.mockClear();
    for (let i = 0; i < 4; i += 1) report();
    expect(drawn).not.toHaveBeenCalled();
  });

  it('works out one drawing for each new card, also when a later report passes an earlier one over', () => {
    card = { ...LARGE };
    stub();
    show('20');
    const drawings = vi.mocked(breakerNames).mock.calls.length;
    act(() => {
      // one report of a low priority, and a second of a high one before React has drawn for the first
      card = { ...SMALL };
      startTransition(() => resize());
      card = { w: 700, h: 700 };
      resize();
    });
    // the second card's drawing, worked out once: not again when React gets to the first report
    expect(vi.mocked(breakerNames).mock.calls.length).toBe(drawings + 1);
  });
});

describe('a card that has moved, on the page', () => {
  /** The library-open cards of windows of 1000x700, 1366x768, 1920x1080, 1280x720 and 1366x650. */
  const [TINY, COMMON, WIDE, SHORT, LOW] = [
    { w: 708, h: 520 },
    { w: 1074, h: 588 },
    { w: 1628, h: 900 },
    { w: 988, h: 540 },
    { w: 1074, h: 470 },
  ];
  const at = (c: { w: number; h: number }) => {
    card = { ...c };
    report();
    return viewBox();
  };
  const opened = (id: PlantId, c: { w: number; h: number }) => {
    card = { ...c };
    const { unmount } = show(id);
    const seen = viewBox();
    unmount();
    return seen;
  };

  it.each(['20', '30'] as const)(
    '%s: gives what a fresh opening gives, after any history',
    (id) => {
      stub();
      for (const to of [LOW, SHORT]) {
        const fresh = opened(id, to);
        for (const history of [[TINY], [COMMON], [WIDE], [SHORT, TINY], [WIDE, COMMON]]) {
          card = { ...history[0]! };
          const { unmount } = show(id);
          history.slice(1).forEach(at);
          expect(at(to), `${JSON.stringify(history)} to ${to.w}x${to.h}`).toBe(fresh);
          unmount();
        }
      }
    },
  );

  it.each(['20', '30'] as const)('%s: comes to rest with a bar around the card', (id) => {
    stub();
    for (const c of [LOW, SHORT, COMMON, { w: 1100, h: 600 }])
      for (const bar of [15, 17])
        for (const [dw, dh] of [
          [bar, 0],
          [0, bar],
          [bar, bar],
        ] as const) {
          card = { ...c };
          const { unmount } = show(id);
          const less = { w: c.w - dw, h: c.h - dh };
          at(less);
          const seen = [c, less, c, less, c, less].map(at);
          expect(new Set(seen).size, `${c.w}x${c.h} less ${dw}x${dh}`).toBe(1);
          unmount();
        }
  });

  it('stays while the voltage alarm box takes its own row and leaves it', () => {
    card = { ...LOW };
    stub();
    const row = () => (document.querySelector('.dg-nav.flow') ? 34 : 0);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.classList.contains('dg-nav')) return 32;
      return this.classList.contains('dg-area') ? card.h + 4 - row() : 0;
    });
    show('30');
    const first = viewBox();
    for (let i = 0; i < 6; i += 1) {
      document.querySelector('.dg-nav')!.classList.toggle('flow');
      report();
      expect(viewBox()).toBe(first);
    }
  });

  it.each(['20', '30'] as const)('%s: comes to rest after the library slides', (id) => {
    stub();
    for (const c of [LOW, SHORT, COMMON]) {
      card = { ...c };
      const { unmount } = show(id);
      for (const [closed, from, to] of [
        [true, c.w, c.w + 184],
        [false, c.w + 184, c.w],
      ] as const) {
        document.body.classList.toggle('lib-collapsed', closed);
        const step = Math.sign(to - from) * 12;
        for (let w = from; Math.abs(to - w) > 12; w += step) at({ w: w + step, h: c.h });
        const end = at({ w: to, h: c.h });
        const seen = [15, 0, 15, 0, 15, 0].map((bar) => at({ w: to - bar, h: c.h }));
        // the first bar may draw anew, once; from then on one drawing
        expect(new Set(seen.slice(1)).size, `${c.w}x${c.h} closed ${closed} ${end}`).toBe(1);
      }
      unmount();
    }
    document.body.classList.remove('lib-collapsed');
  });
});

/* each of these fails when one line of the measuring is left out */
describe('what "Fit" measures', () => {
  const CARD = { w: 1200, h: 700 };
  const units = () => Number(viewBox()!.split(' ')[2]);
  const scale = () => Number(widthOf()) / units();

  it('is the same after a zoom that brought the area its own scroll bars', () => {
    card = { ...CARD };
    stub();
    // as on the page: a drawing larger than the card has bars, which take from the room inside it
    bars = () =>
      Number(document.querySelector('.dg-svg > svg')?.getAttribute('width')) > card.w ? 15 : 0;
    show('image');
    const first = widthOf();
    expect(scale()).toBeGreaterThanOrEqual(1);
    press('Zoom in');
    expect(bars()).toBe(15);
    report();
    press('Fit');
    expect(widthOf()).toBe(first);
  });

  it('keeps the smaller room when a bar of the area’s own leaves again', () => {
    card = { ...CARD };
    stub();
    show('image');
    expect(scale()).toBeGreaterThanOrEqual(1);
    const first = widthOf();
    bars = () => 15;
    report();
    const less = widthOf();
    expect(less).not.toBe(first);
    bars = () => 0;
    report();
    expect(widthOf()).toBe(less);
  });

  it('keeps the smaller card for a shrunk drawing when a bar around it leaves again', () => {
    card = { ...SMALL };
    stub();
    show('20');
    expect(scale()).toBeLessThan(1);
    const first = widthOf();
    card = { w: SMALL.w, h: SMALL.h - 15 };
    report();
    const less = widthOf();
    expect(less).not.toBe(first);
    card = { ...SMALL };
    report();
    expect(widthOf()).toBe(less);
  });

  it('keeps the drawing object where a new card gives an equal drawing', () => {
    // a drawing spread over the card's width is arranged anew for each card, so equal is not the same by itself
    card = { ...CARD };
    stub();
    show('image');
    const drawings = vi.mocked(breakerNames).mock.calls.length;
    const first = viewBox();
    // a little higher: a new card, for which the same drawing is arranged once more
    card = { w: CARD.w, h: CARD.h + 10 };
    report();
    expect(viewBox()).toBe(first);
    expect(vi.mocked(breakerNames).mock.calls.length).toBe(drawings);
  });

  it('sets up no other observer for another drawing: the effect does not follow the drawing', () => {
    card = { ...SMALL };
    stub();
    show('20');
    const seen = watches;
    const first = viewBox();
    card = { ...LARGE };
    report();
    expect(viewBox()).not.toBe(first);
    expect(watches).toBe(seen);
  });
});
