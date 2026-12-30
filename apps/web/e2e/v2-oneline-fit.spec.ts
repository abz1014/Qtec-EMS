import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';

// "Fit" shows the whole plant without a scroll bar, shrunk to fit down to 70 %.

// a browser of its own: the headless one hides every scroll bar unless told not to
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

const FIT_MIN = 0.7;
const SIZES = [
  [1280, 720],
  [1310, 800],
  [1366, 650],
  [1366, 768],
  [1400, 768],
  [1400, 900],
  [1536, 730],
  [1600, 760],
  [1680, 900],
  [1720, 900],
  [1920, 950],
  [1920, 1080],
] as const;

/**
 * The only windows in which "Fit" still has a scroll bar on the page, by plant and library panel, with the scale the
 * whole plant would need there. Every other window here has none, for every plant.
 */
const SCROLLS: Record<string, number> = {
  '20 open 1280x720': 0.693,
  '30 open 1280x720': 0.624,
  '30 open 1310x800': 0.689,
  '30 open 1366x768': 0.68,
};

/**
 * 30 meters at 1366x650, where either of two arrangements may stand: the one shown largest (a page opened there), or
 * the one the window before had, kept because it has only a vertical bar; then it needs less. `cut` is the most
 * meters not wholly showing.
 */
const EITHER: Record<string, { largest: number; kept: number; cut: number }> = {
  '30 open 1366x650': { largest: 0.618, kept: 0.542, cut: 5 },
  '30 closed 1366x650': { largest: 0.672, kept: 0.618, cut: 3 },
};

interface Hooks {
  __qtecMock: { setFault: (id: string, f: string | null) => void };
}

const fault = (page: Page, id: string, on: boolean) =>
  page.evaluate(
    ([id, on]) =>
      (window as unknown as Hooks).__qtecMock.setFault(id as string, on ? 'undervoltage' : null),
    [id, on] as const,
  );

/** Everything about the drawing in `root` (the card or the dialog), from the boxes on screen. */
const measure = (root: Locator) =>
  root.evaluate((el) => {
    const area = el.querySelector<HTMLElement>('.dg-area')!;
    const svg = area.querySelector<SVGSVGElement>('.dg-svg > svg')!;
    const nav = el.querySelector<HTMLElement>('.dg-nav')!;
    const vb = svg.viewBox.baseVal;
    const shown = svg.getBoundingClientRect().width / vb.width;
    // what an alarm box with a row of its own takes from the drawing is room the drawing should have had
    const own = nav.classList.contains('flow')
      ? nav.offsetHeight + 2 + (parseFloat(getComputedStyle(nav).marginTop) || 0)
      : 0;
    const needed = Math.min(
      (area.offsetWidth - 4) / vb.width,
      (area.offsetHeight - 4 + own) / vb.height,
    );
    const view = area.getBoundingClientRect();
    const boxes = (sel: string) =>
      [...svg.querySelectorAll(sel)].map((e) => ({
        e,
        r: e.getBoundingClientRect(),
      }));
    const drawn = boxes('.dg-hit, .dg-eq, text.dg-t');
    const meets = (a: DOMRect, b: DOMRect) =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
      Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
    const faults: string[] = [];
    const name = (e: Element) => e.getAttribute('aria-label') ?? e.textContent ?? '?';
    for (const { e, r } of drawn)
      if (
        r.left < view.left - 1 ||
        r.top < view.top - 1 ||
        r.right > view.right + 1 ||
        r.bottom > view.bottom + 1
      )
        faults.push(`${name(e)}: not wholly in the card`);
    for (const over of [el.querySelector('.dg-zoom')!, nav]) {
      const o = over.getBoundingClientRect();
      for (const { e, r } of drawn)
        if (meets(o, r)) faults.push(`${name(e)}: under ${over.className}`);
    }
    const plates = boxes('.dg-hit');
    plates.forEach((a, i) =>
      plates.slice(i + 1).forEach((b) => {
        if (meets(a.r, b.r)) faults.push(`${name(a.e)} over ${name(b.e)}`);
      }),
    );
    const widestPlate = Math.max(...plates.map((p) => p.r.width));
    const narrowestPicture = Math.min(...boxes('.dg-eq').map((p) => p.r.width));
    return {
      needed,
      shown,
      bars: area.scrollWidth > area.clientWidth || area.scrollHeight > area.clientHeight,
      faults: faults.slice(0, 5),
      plates: { widestPlate, narrowestPicture },
      scaleVar: parseFloat(getComputedStyle(svg).getPropertyValue('--dg-scale')),
    };
  });

/** Two readings in a row agree. */
async function rest(root: Locator) {
  const read = () =>
    root.locator('.dg-area').evaluate((a) => {
      const s = a.querySelector('.dg-svg > svg')!;
      return `${s.getAttribute('viewBox')} ${s.getAttribute('width')} ${a.clientWidth}x${a.clientHeight}`;
    });
  let last = '';
  await expect
    .poll(
      async () => {
        const now = await read();
        const same = now === last;
        last = now;
        return same;
      },
      { intervals: [400] },
    )
    .toBe(true);
}

/** Meters whose plate is not wholly in the part of the card that shows. */
const cutMeters = (root: Locator) =>
  root.locator('.dg-area').evaluate((a) => {
    const left = a.getBoundingClientRect().left;
    const top = a.getBoundingClientRect().top;
    return [...a.querySelectorAll('.dg-meter[data-device] .dg-hit')].filter((m) => {
      const r = m.getBoundingClientRect();
      return r.right > left + a.clientWidth + 1 || r.bottom > top + a.clientHeight + 1;
    }).length;
  });

async function eitherArrangement(root: Locator, key: string, what: string) {
  const want = EITHER[key]!;
  const got = await measure(root);
  const sideways = await root.locator('.dg-area').evaluate((a) => a.scrollWidth - a.clientWidth);
  const is = (needed: number) => Math.abs(got.needed - needed) < 0.005;
  expect
    .soft(
      is(want.largest) || (is(want.kept) && sideways === 0),
      `${what}: needs ${got.needed.toFixed(3)}, sideways ${sideways} px: neither permitted arrangement`,
    )
    .toBe(true);
  expect.soft(got.bars, `${what}: scroll bar on the page`).toBe(true);
  expect.soft(await cutMeters(root), `${what}: meters cut`).toBeLessThanOrEqual(want.cut);
}

/**
 * A known fault of the owner's meter, to be repaired after 2 January 2027: 30 meters, library open, 768 px high, from
 * 1367 to 1379 px wide, two meters stick out at the right by about 21 to 26 px, with a sideways bar. When it is
 * repaired, the band goes back to 0.
 */
const cutAllowed = (width: number) => (width >= 1367 && width <= 1379 ? 2 : 0);

async function check(root: Locator, what: string, table: string[]) {
  await rest(root);
  const m = await measure(root);
  table.push(
    `${what}: needed ${m.needed.toFixed(3)} shown ${m.shown.toFixed(3)} bars ${m.bars ? 'yes' : 'no'}`,
  );
  expect.soft(m.scaleVar, `${what}: --dg-scale`).toBeCloseTo(m.shown, 2);
  expect
    .soft(m.plates.widestPlate, `${what}: plates smaller than the pictures`)
    .toBeLessThan(m.plates.narrowestPicture);
  if (m.needed >= FIT_MIN) {
    expect.soft(m.bars, `${what}: needs ${m.needed.toFixed(3)}, no scroll bar`).toBe(false);
    expect.soft(m.faults, what).toEqual([]);
    expect.soft(m.shown, what).toBeGreaterThanOrEqual(Math.min(1, m.needed) - 0.012);
  } else expect.soft(m.shown, `${what}: not under 70 %`).toBeCloseTo(FIT_MIN, 2);
  return m.shown;
}

async function open(
  browser: Browser,
  baseURL: string,
  plant: string,
  closed: boolean,
): Promise<Page> {
  const page = await browser.newPage({
    baseURL,
    viewport: { width: 1920, height: 1080 },
    locale: 'en-GB',
    timezoneId: 'Asia/Karachi',
  });
  await page.addInitScript((c) => localStorage.setItem('ems.lib.collapsed', c), closed ? '1' : '0');
  await page.goto(`/diagrams/one-line?ui=v2&plant=${plant}`);
  await expect(page.locator('.dg-meter[data-device]').first()).toBeVisible();
  return page;
}

test.describe('v2 one-line diagram, "Fit" shows the whole plant', () => {
  for (const plant of ['image', '20', '30'])
    for (const closed of [false, true])
      test(`plant=${plant}, library ${closed ? 'closed' : 'open'}: no scroll bar from 70 % up`, async ({
        browser,
        baseURL,
      }) => {
        test.setTimeout(240_000);
        const page = await open(browser, baseURL!, plant, closed);
        const id = (await page
          .locator('.dg-meter[data-device]')
          .first()
          .getAttribute('data-device'))!;
        const table: string[] = [];
        for (const alarm of [false, true]) {
          if (alarm) {
            await fault(page, id, true);
            await expect(page.locator('.dg-nav-cnt')).toContainText('of ', { timeout: 40_000 });
          }
          for (const [w, h] of SIZES) {
            await page.setViewportSize({ width: w, height: h });
            const what = `${plant} ${w}x${h} library ${closed ? 'closed' : 'open'} ${alarm ? 'alarm' : 'no alarm'}`;
            const onPage = await check(page.locator('.dg-ref'), `${what} page`, table);
            const key = `${plant} ${closed ? 'closed' : 'open'} ${w}x${h}`;
            const listed = SCROLLS[key];
            const got = await measure(page.locator('.dg-ref'));
            if (key in EITHER) await eitherArrangement(page.locator('.dg-ref'), key, what);
            else {
              expect.soft(got.bars, `${what}: scroll bar on the page`).toBe(listed !== undefined);
              if (listed !== undefined) expect.soft(got.needed, what).toBeCloseTo(listed, 2);
            }
            // from 1366x768 up no meter is cut, also where there is a bar
            if (w >= 1366 && h >= 768)
              expect.soft(await cutMeters(page.locator('.dg-ref')), what).toBe(0);
            await page.getByRole('button', { name: 'Maximize' }).click();
            const maximized = await check(page.getByRole('dialog'), `${what} maximized`, table);
            expect
              .soft(maximized, `${what}: "Maximize" shows no less than the page`)
              .toBeGreaterThanOrEqual(Math.min(onPage, 1) - 0.002);
            // 30 meters in the smallest common laptop window: the dialog has just room, without a bar
            if (plant === '30' && w === 1536) {
              const over = await page
                .getByRole('dialog')
                .locator('.dg-area')
                .evaluate((a) => {
                  const m = a.closest('.g-modal')!;
                  return [
                    a.scrollWidth - a.clientWidth,
                    a.scrollHeight - a.clientHeight,
                    m.scrollWidth - m.clientWidth,
                  ];
                });
              expect.soft(over, `${what}: "Maximize" opens without a bar`).toEqual([0, 0, 0]);
            }
            await page.keyboard.press('Escape');
            await expect(page.getByRole('dialog')).toHaveCount(0);
          }
        }
        console.log(table.join('\n'));
        await page.close();
      });

  for (const closed of [false, true])
    for (const from of [null, [1310, 800]] as const)
      test(`30 meters, 1366x650, library ${closed ? 'closed' : 'open'}, ${from ? 'resized there from 1310x800' : 'opened there'}: a permitted arrangement`, async ({
        browser,
        baseURL,
      }) => {
        const [width, height] = from ?? [1366, 650];
        const page = await browser.newPage({
          baseURL,
          viewport: { width, height },
          locale: 'en-GB',
          timezoneId: 'Asia/Karachi',
        });
        await page.addInitScript(
          (c) => localStorage.setItem('ems.lib.collapsed', c),
          closed ? '1' : '0',
        );
        await page.goto('/diagrams/one-line?ui=v2&plant=30');
        const card = page.locator('.dg-ref');
        await expect(card.locator('.dg-meter[data-device]')).toHaveCount(30);
        await rest(card);
        if (from) {
          await page.setViewportSize({ width: 1366, height: 650 });
          await rest(card);
        }
        const key = `30 ${closed ? 'closed' : 'open'} 1366x650`;
        await eitherArrangement(card, key, key);
        console.log(key, from ? 'resized' : 'opened', (await measure(card)).needed.toFixed(3));
        await page.close();
      });

  // the sweeps step by 1 to 4 px and may pass over an edge of the band
  for (const width of [1366, 1374, 1380])
    test(`30 meters, ${width}x768 opened fresh, library open: at most ${cutAllowed(width)} meters cut`, async ({
      browser,
      baseURL,
    }) => {
      const page = await browser.newPage({
        baseURL,
        viewport: { width, height: 768 },
        locale: 'en-GB',
        timezoneId: 'Asia/Karachi',
      });
      await page.addInitScript(() => localStorage.setItem('ems.lib.collapsed', '0'));
      await page.goto('/diagrams/one-line?ui=v2&plant=30');
      const card = page.locator('.dg-ref');
      await expect(card.locator('.dg-meter[data-device]')).toHaveCount(30);
      await rest(card);
      const cut = await cutMeters(card);
      console.log(`${width}x768 opened: ${cut} meters cut`);
      expect(cut).toBeLessThanOrEqual(cutAllowed(width));
      await page.close();
    });

  test('30 meters, library open: no meter cut at 1366x768 on opening, and after a smaller window', async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    const page = await browser.newPage({
      baseURL,
      viewport: { width: 1366, height: 768 },
      locale: 'en-GB',
      timezoneId: 'Asia/Karachi',
    });
    await page.addInitScript(() => localStorage.setItem('ems.lib.collapsed', '0'));
    await page.goto('/diagrams/one-line?ui=v2&plant=30');
    const card = page.locator('.dg-ref');
    await expect(card.locator('.dg-meter[data-device]')).toHaveCount(30);
    // with this meter the plant needs 68 % at 1366x768: a short vertical bar there, none in the larger windows
    const whole = async (when: string, bar: boolean) => {
      await rest(card);
      expect((await measure(card)).bars, `${when}: scroll bar`).toBe(bar);
      expect(await cutMeters(card), `${when}: meters cut`).toBe(0);
    };
    await whole('on opening', true);
    for (const [width, height] of [
      [1366, 768],
      [1536, 730],
      [1600, 760],
    ] as const) {
      await page.setViewportSize({ width: 1280, height: 720 });
      await rest(card);
      await page.setViewportSize({ width, height });
      await whole(`${width}x${height} after 1280x720`, height === 768);
    }
    await page.close();
  });

  test('"-" goes as far as "Fit" and no further; "+", "100%" and "Fit" from there', async ({
    browser,
    baseURL,
  }) => {
    // library closed: with it open the plant needs less than 70 % here
    const page = await open(browser, baseURL!, '30', true);
    await page.setViewportSize({ width: 1366, height: 768 });
    const card = page.locator('.dg-ref');
    const button = (name: string) => card.getByRole('button', { name, exact: true });
    await rest(card);
    const fit = await measure(card);
    expect(fit.shown).toBeLessThan(1);
    expect(fit.bars).toBe(false);
    await expect(button('Fit')).toHaveAttribute('aria-pressed', 'true');
    await expect(button('Zoom out')).toHaveAttribute('aria-disabled', 'true');
    await button('Zoom in').click();
    await rest(card);
    expect((await measure(card)).shown).toBeCloseTo(1, 2);
    expect((await measure(card)).bars).toBe(true);
    await button('Zoom out').click();
    await rest(card);
    const down = await measure(card);
    expect(down.shown).toBeCloseTo(fit.shown, 2);
    expect(down.bars).toBe(false);
    await expect(button('Zoom out')).toHaveAttribute('aria-disabled', 'true');
    await button('100%').click();
    await rest(card);
    expect((await measure(card)).shown).toBeCloseTo(1, 2);
    await button('Fit').click();
    await rest(card);
    expect((await measure(card)).bars).toBe(false);
    expect((await measure(card)).shown).toBeCloseTo(fit.shown, 2);
    // the hover box keeps the size of its words
    await card.locator('.dg-hit').first().hover();
    await expect(card.locator('.dg-tip')).toHaveCSS('font-size', '12px');
    // paper takes no scale from the screen
    await page.emulateMedia({ media: 'print' });
    expect(
      await card
        .locator('.dg-svg > svg')
        .evaluate((s) => getComputedStyle(s).getPropertyValue('--dg-scale')),
    ).toBe('');
    await page.close();
  });

  // the drawing must come to rest after every small step through 100 % and through 70 %, with real scroll bars:
  // the clock runs, the "Energy held" note is there (default plant), and an alarm comes and goes on the way
  // `rowFirst`: the window is narrow for a moment first, so that the alarm box has taken a row of its own, which it
  // keeps: from then on the choice between that row and the one line beside the zoom buttons is in play
  for (const [plant, from, to, limit, rowFirst] of [
    ['default', [1366, 750], [1366, 690], 1, false],
    ['default', [1366, 790], [1366, 690], 1, true],
    ['30', [1366, 795], [1366, 740], FIT_MIN, false],
    ['30', [1366, 880], [1366, 740], FIT_MIN, true],
    ['30', [1450, 768], [1300, 768], FIT_MIN, false],
    // wholly under 70 % with this meter (no limit to go through), and opened in another arrangement than the one above
    ['30', [1366, 768], [1300, 768], null, false],
    ['30', [1870, 1080], [1800, 1080], 1, false],
  ] as const)
    test(`plant=${plant}, ${from.join('x')} to ${to.join('x')} in steps of 1 to 4 px${rowFirst ? ', after the box took a row' : ''}: it rests at every step`, async ({
      browser,
      baseURL,
    }) => {
      test.setTimeout(240_000);
      const page = await browser.newPage({
        baseURL,
        viewport: { width: from[0], height: from[1] },
        locale: 'en-GB',
        timezoneId: 'Asia/Karachi',
      });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      if (plant === 'default')
        await page.clock.install({ time: new Date('2026-12-15T07:45:00+05:00') });
      await page.goto(`/diagrams/one-line?ui=v2${plant === 'default' ? '' : `&plant=${plant}`}`);
      const card = page.locator('.dg-ref');
      await expect(card.locator('.dg-meter[data-device]').first()).toBeVisible();
      if (plant === 'default') await expect(page.getByTestId('held-note')).toBeVisible();
      const id = (await card
        .locator('.dg-meter[data-device]')
        .first()
        .getAttribute('data-device'))!;

      if (rowFirst) {
        await page.setViewportSize({ width: 700, height: 768 });
        await expect(card.locator('.dg-nav.flow')).toBeVisible();
        await page.setViewportSize({ width: from[0], height: from[1] });
        await rest(card);
      }
      const span = Math.max(from[0] - to[0], from[1] - to[1]);
      const down: number[] = [0];
      for (let i = 0; down.at(-1)! < span; i += 1)
        down.push(Math.min(span, down.at(-1)! + [1, 2, 3, 4][i % 4]!));
      const steps = [...down, ...down.slice(0, -1).reverse()];
      const needed: number[] = [];
      /** The two 30-meter sweeps in width: from 1366x768 up no meter is cut; below, how many at most. */
      const byWidth = plant === '30' && from[1] === 768;
      let cutBelow = 0;
      for (const [i, d] of steps.entries()) {
        const w = from[0] - (from[0] > to[0] ? d : 0);
        const h = from[1] - (from[1] > to[1] ? d : 0);
        await page.setViewportSize({ width: w, height: h });
        // an alarm comes a third of the way, goes in the middle of the way back; it takes some seconds, and it may
        // change the drawing once
        const alarm = card.locator('.dg-nav-time');
        if (i === Math.floor(steps.length / 3)) {
          await fault(page, id, true);
          await expect(alarm).toContainText('Time Since', { timeout: 40_000 });
        }
        // (the box keeps the alarm that has ended)
        if (i === Math.floor((steps.length * 3) / 4)) await fault(page, id, false);
        await rest(card);
        const changes = await card.locator('.dg-area').evaluate(
          (a) =>
            new Promise<number>((done) => {
              let n = 0;
              const seen = new MutationObserver((list) => {
                n += list.filter((m) => m.attributeName === 'width').length;
              });
              seen.observe(a.querySelector('.dg-svg > svg')!, { attributes: true });
              setTimeout(() => {
                seen.disconnect();
                done(n);
              }, 300);
            }),
        );
        expect(changes, `${w}x${h}: the drawing rests`).toBe(0);
        const m = await measure(card);
        needed.push(m.needed);
        if (m.needed >= FIT_MIN + 0.002)
          expect.soft(m.bars, `${w}x${h}: needs ${m.needed.toFixed(3)}, no scroll bar`).toBe(false);
        if (byWidth) {
          const cut = await cutMeters(card);
          if (w >= 1366)
            expect.soft(cut, `${w}x${h}: meters cut`).toBeLessThanOrEqual(cutAllowed(w));
          else cutBelow = Math.max(cutBelow, cut);
        }
        if (limit === null) {
          expect.soft(m.needed, `${w}x${h}: needed`).toBeLessThan(FIT_MIN);
          expect.soft(m.shown, `${w}x${h}: shown`).toBeCloseTo(FIT_MIN, 2);
        }
        expect(errors, `${w}x${h}`).toEqual([]);
      }
      if (byWidth)
        console.log(
          `${from.join('x')}..${to.join('x')}: at most ${cutBelow} meters cut below 1366`,
        );
      console.log(
        `${plant} ${from.join('x')}..${to.join('x')}: ${steps.length} steps, needed ${Math.min(...needed).toFixed(3)} to ${Math.max(...needed).toFixed(3)}`,
      );
      // the sweep did go through the limit
      if (limit !== null) {
        expect(Math.min(...needed)).toBeLessThan(limit);
        expect(Math.max(...needed)).toBeGreaterThan(limit);
      }
      await page.close();
    });

  // a bar AROUND the card: in a low window the page scrolls, and its bar takes width from the card as it comes
  test('the page’s own scroll bar coming and going in low windows: the drawing rests', async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(240_000);
    const page = await open(browser, baseURL!, 'image', false);
    const card = page.locator('.dg-ref');
    const seen = new Set<boolean>();
    for (const width of [1366, 932]) {
      const down: number[] = [];
      for (let h = 700, i = 0; h >= 420; h -= [1, 2, 3, 4][i++ % 4]! * 2) down.push(h);
      for (const h of [...down, ...down.slice(0, -1).reverse()]) {
        await page.setViewportSize({ width, height: h });
        await rest(card);
        const at = await card.locator('.dg-area').evaluate(
          (a) =>
            new Promise<{ redraws: number; pageBar: boolean }>((done) => {
              let redraws = 0;
              const watch = new MutationObserver((list) => {
                redraws += list.filter((m) => m.attributeName === 'width').length;
              });
              watch.observe(a.querySelector('.dg-svg > svg')!, { attributes: true });
              setTimeout(() => {
                watch.disconnect();
                let e = a.parentElement;
                while (
                  e &&
                  !(
                    e.scrollHeight > e.clientHeight &&
                    /auto|scroll/.test(getComputedStyle(e).overflowY)
                  )
                )
                  e = e.parentElement;
                done({ redraws, pageBar: e !== null });
              }, 250);
            }),
        );
        expect(at.redraws, `${width}x${h}: the drawing rests`).toBe(0);
        seen.add(at.pageBar);
      }
    }
    expect([...seen].sort(), 'windows with and without the page’s bar').toEqual([false, true]);
    await page.close();
  });
});
