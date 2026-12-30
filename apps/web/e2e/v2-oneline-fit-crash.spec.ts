import { chromium, expect, test, type Page } from '@playwright/test';
import { E2E_NOW } from './support/test';
import { watchPage } from './support/watch';

// "Fit" after a zoom and another window size: the page stays, the drawing comes to rest, and "Fit" a second
// time changes nothing. It once ended in "This page could not be loaded" (React error 185), at "Fit" or
// already at the window's new size under the chosen zoom; the failures say which, and are counted apart.

const PLANTS = ['image', '20', '30', 'off'] as const; // "off": the default meters

const SIZE_PAIRS = [
  ['1920x1080', '1366x768'],
  ['1536x864', '1280x720'],
  ['1920x1080', '1310x800'],
  ['1720x900', '1366x650'],
  ['1600x760', '1536x730'],
  ['1920x1080', '1536x730'],
  ['1720x900', '1280x720'],
  ['1600x760', '1310x800'],
] as const;
/** Every pair both ways: to a smaller window and to a larger one. */
const MOVES = [
  ...SIZE_PAIRS.map(([a, b]) => [a, b] as const),
  ...SIZE_PAIRS.map(([a, b]) => [b, a] as const),
];

const ZOOMS = [['100%', '+', '+'], ['100%'], ['+'], ['100%', '-'], []] as const;

/**
 * Where the drawing is, and the library panel: "moving" toggles it after the zoom and presses "Fit" while it
 * still moves, "moved" once it has stopped. "Maximize" covers the panel, so there it only stays as it is.
 */
const PLACES = [
  { max: false, closed: false, toggle: 'no' },
  { max: false, closed: true, toggle: 'no' },
  { max: false, closed: false, toggle: 'moving' },
  { max: false, closed: true, toggle: 'moving' },
  { max: false, closed: false, toggle: 'moved' },
  { max: false, closed: true, toggle: 'moved' },
  { max: true, closed: false, toggle: 'no' },
  { max: true, closed: true, toggle: 'no' },
] as const;

/** Cases of one round on one page; the whole set runs `ROUNDS` times. */
const CASES = 8;
const ROUNDS = 2;

interface Case {
  from: string;
  to: string;
  zoom: readonly string[];
  place: (typeof PLACES)[number];
}

/** The cases of page number `n`: each list walks the moves, zooms and places from its own start. */
const casesOf = (n: number): Case[] =>
  Array.from({ length: CASES }, (_, i) => {
    const k = n * CASES + i;
    const [from, to] = MOVES[k % MOVES.length]!;
    return {
      from,
      to,
      zoom: ZOOMS[(k + Math.floor(k / MOVES.length)) % ZOOMS.length]!,
      place: PLACES[(k + Math.floor(k / PLACES.length)) % PLACES.length]!,
    };
  });

const size = (s: string) => {
  const [width, height] = s.split('x').map(Number);
  return { width: width!, height: height! };
};

const BUTTONS: Record<string, string> = {
  '100%': '100%',
  '+': 'Zoom in',
  '-': 'Zoom out',
  Fit: 'Fit',
};

const isGone = async (page: Page) => (await page.getByText(/could not be loaded/i).count()) > 0;

async function press(page: Page, max: boolean, key: string) {
  const root = max ? page.getByRole('dialog') : page.locator('.dg-ref');
  const button = root.getByRole('button', { name: BUTTONS[key]!, exact: true });
  // nothing to do at an end of the zoom steps
  if (await button.isEnabled({ timeout: 3_000 })) await button.click({ timeout: 3_000 });
}

/**
 * The scale and size of the drawing once they have stood still for 10 frames and `ms`; `null` when the
 * drawing is not there, and "restless" when it never stands still.
 */
const atRest = (page: Page, max: boolean, ms = 500) =>
  page.evaluate(
    ([max, ms]) =>
      new Promise<string | null>((done) => {
        const start = performance.now();
        let last = '';
        let since = start;
        let frames = 0;
        const look = () => {
          const root = document.querySelector(max ? '[role="dialog"]' : '.dg-ref');
          const area = root?.querySelector('.dg-area');
          const svg = area?.querySelector('.dg-svg > svg');
          if (!area || !svg) return done(null);
          const r = svg.getBoundingClientRect();
          const now = `${svg.getAttribute('viewBox')} drawn ${r.width.toFixed(1)}x${r.height.toFixed(1)} in ${area.clientWidth}x${area.clientHeight}`;
          const t = performance.now();
          if (now === last) frames += 1;
          else {
            last = now;
            since = t;
            frames = 0;
          }
          if (frames >= 10 && t - since >= ms) return done(now);
          if (t - start > 5_000) return done(`restless, last ${now}`);
          requestAnimationFrame(look);
        };
        look();
      }),
    [max, ms] as const,
  );

async function open(page: Page, plant: string) {
  await page.goto(`/diagrams/one-line?ui=v2&plant=${plant}`);
  await expect(page.locator('.dg-meter[data-device]').first()).toBeVisible();
}

/** When the page was found gone. */
const MOMENTS = [
  'before the case',
  'at the window resize',
  'at the library panel',
  'at "Fit"',
  'at a second "Fit"',
] as const;
type Moment = (typeof MOMENTS)[number];

interface Fault {
  /** set when the page is gone */
  gone?: Moment;
  text: string;
}

/** What went wrong in one case; `null` when nothing did. `at` follows the case's steps. */
async function run(page: Page, c: Case, at: { moment: Moment }): Promise<Fault | null> {
  const { max, closed, toggle } = c.place;
  const gone = (): Fault => ({ gone: at.moment, text: `the page is gone ${at.moment}` });
  await page.setViewportSize(size(c.from));
  const panel = (shut: boolean) =>
    page.getByRole('button', { name: `${shut ? 'Collapse' : 'Expand'} library panel` });
  const libraryIsShut = await panel(false).isVisible();
  if (libraryIsShut !== closed) await panel(closed).click({ timeout: 5_000 });
  if (max) await page.getByRole('button', { name: 'Maximize' }).click({ timeout: 5_000 });
  // from "Fit" at rest, as a person would
  await press(page, max, 'Fit');
  await atRest(page, max, 200);
  for (const key of c.zoom) await press(page, max, key);
  at.moment = 'at the window resize';
  await page.setViewportSize(size(c.to));
  if ((await atRest(page, max, 200)) === null || (await isGone(page))) return gone();
  if (toggle !== 'no') {
    at.moment = 'at the library panel';
    await panel(!closed).click({ timeout: 5_000 });
    // the panel takes 0.2 s
    await page.waitForTimeout(toggle === 'moving' ? 60 : 400);
    if (await isGone(page)) return gone();
  }
  at.moment = 'at "Fit"';
  await press(page, max, 'Fit');
  const first = await atRest(page, max);
  if (first === null || (await isGone(page))) return gone();
  if (first.startsWith('restless')) return { text: `"Fit" does not come to rest: ${first}` };
  at.moment = 'at a second "Fit"';
  await press(page, max, 'Fit');
  const second = await atRest(page, max, 200);
  if (second === null || (await isGone(page))) return gone();
  if (second !== first)
    return { text: `a second "Fit" changes the drawing: ${first} -> ${second}` };
  if (max) {
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 5_000 });
  }
  return null;
}

test.describe('v2 one-line diagram, "Fit" after a zoom and another window size', () => {
  for (const bars of [true, false])
    PLANTS.forEach((plant, n) =>
      test(`plant=${plant}, ${bars ? 'visible' : 'hidden'} scroll bars: the page stays and comes to rest`, async ({
        baseURL,
      }) => {
        // 16 cases, well under a minute on a desk machine; a slower one needs the rest
        test.setTimeout(120_000);
        // a browser of its own: the headless one hides every scroll bar unless told not to
        const browser = await chromium.launch(
          bars ? { ignoreDefaultArgs: ['--hide-scrollbars'] } : {},
        );
        const failures: string[] = [];
        const goneAt = new Map<Moment, number>();
        let done = 0;
        try {
          const page = await browser.newPage({
            baseURL,
            viewport: size('1920x1080'),
            locale: 'en-GB',
            timezoneId: 'Asia/Karachi',
          });
          // only the date is held: timers and frames run as in a browser
          await page.clock.setFixedTime(E2E_NOW);
          const seen = watchPage(page);
          await open(page, plant);
          for (let round = 1; round <= ROUNDS; round += 1)
            for (const c of casesOf(bars ? n : n + PLANTS.length)) {
              const what =
                `plant=${plant} ${c.from} -> ${c.to}, zoom [${c.zoom.join(' ')}], ` +
                `${c.place.max ? 'maximized' : 'page'}, library ${c.place.closed ? 'closed' : 'open'}` +
                `${c.place.toggle === 'no' ? '' : ` then toggled (${c.place.toggle})`}, round ${round}`;
              done += 1;
              const at: { moment: Moment } = { moment: 'before the case' };
              let fault: Fault | null;
              try {
                fault = await run(page, c, at);
              } catch (e) {
                fault = (await isGone(page))
                  ? { gone: at.moment, text: `the page is gone ${at.moment}` }
                  : { text: `step failed ${at.moment}: ${(e as Error).message.split('\n')[0]}` };
              }
              if (fault?.gone) goneAt.set(fault.gone, (goneAt.get(fault.gone) ?? 0) + 1);
              let wrong = fault?.text ?? null;
              const errors = seen.consoleEntries
                .splice(0)
                .filter((x) => x.kind === 'page-error' || x.kind === 'console-error')
                .map((x) => x.text.split('\n')[0]!.slice(0, 160));
              if (errors.length)
                wrong = `${wrong ?? 'errors'} | ${[...new Set(errors)].join(' | ')}`;
              if (wrong === null) continue;
              failures.push(`${what}: ${wrong}`);
              await open(page, plant);
            }
        } finally {
          await browser.close();
        }
        const counts = MOMENTS.map((m) => `${m}: ${goneAt.get(m) ?? 0}`).join(', ');
        console.log(
          `${done} cases, ${failures.length} failed; page gone ${counts}\n${failures.join('\n')}`,
        );
        expect(failures).toEqual([]);
      }),
    );
});
