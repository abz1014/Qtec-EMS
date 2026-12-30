import { act, fireEvent, render, screen } from '@testing-library/react';
import { startTransition } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { plantOf, type PlantId } from '@/shared/api/mock/plants';
import { layoutOneLine } from './layout';
import { OneLine } from './OneLine';

const practice = (id: PlantId) => ({
  siteId: 's',
  revision: 1,
  nodes: plantOf(id).nodes.map((n, i) => ({ ...n, sortOrder: i, path: '/', depth: 0 })),
  unassigned: [],
  retired: [],
});

/** The card as jsdom cannot give it, and the observer called by hand. */
let card = { w: 0, h: 0 };
let resize = () => undefined as void;
const stub = () => {
  for (const [name, of] of [
    ['offsetWidth', 'w'],
    ['clientWidth', 'w'],
    ['offsetHeight', 'h'],
    ['clientHeight', 'h'],
  ] as const)
    vi.spyOn(HTMLElement.prototype, name, 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('dg-area') ? card[of] + 4 : 0;
    });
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
    const seen = Array.from({ length: 6 }, (_, i) => at({ w: 1070, h: 584 - 8 * i }));
    expect(new Set(seen).size).toBe(6);
  });
});
