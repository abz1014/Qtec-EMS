import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';

// "Fit" shows the whole plant without a scroll bar, shrunk to fit down to 70 %.

// a browser of its own: the headless one hides every scroll bar unless told not to
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

const FIT_MIN = 0.7;
const SIZES = [
  [1366, 650],
  [1366, 768],
  [1400, 768],
  [1400, 900],
  [1536, 730],
  [1680, 900],
  [1720, 900],
  [1920, 950],
  [1920, 1080],
] as const;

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
            await check(page.locator('.dg-ref'), `${what} page`, table);
            await page.getByRole('button', { name: 'Maximize' }).click();
            await check(page.getByRole('dialog'), `${what} maximized`, table);
            await page.keyboard.press('Escape');
            await expect(page.getByRole('dialog')).toHaveCount(0);
          }
        }
        console.log(table.join('\n'));
        await page.close();
      });

  test('"-" goes as far as "Fit" and no further; "+", "100%" and "Fit" from there', async ({
    browser,
    baseURL,
  }) => {
    const page = await open(browser, baseURL!, '30', false);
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
});
