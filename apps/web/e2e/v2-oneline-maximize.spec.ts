import { expect, test, type Locator, type Page } from '@playwright/test';
import { freezeMockupClock } from './support/clock';

// "Maximize" of the one-line card: the drawing is there, all of it can be reached, and nothing lies over it.
const PLANTS = {
  default: '/diagrams/one-line?ui=v2',
  image: '/diagrams/one-line?ui=v2&plant=image',
  '20': '/diagrams/one-line?ui=v2&plant=20',
  '30': '/diagrams/one-line?ui=v2&plant=30',
  'two transformers': '/diagrams/one-line?fixture=mockup&ui=v2&fixtureTransformers=2',
};
const WINDOWS = [
  [1920, 1080],
  [1366, 768],
  [1280, 600],
  [844, 390],
] as const;
/** Below this height the dialog scrolls and the drawing keeps the card's least height. */
const LOW = 650;

// a browser of its own: the headless one hides every scroll bar unless told not to
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

/** What the drawing is: its size in units and on screen. */
const drawing = (svg: Locator) =>
  svg.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return `${el.getAttribute('viewBox')} ${Math.round(r.width)}x${Math.round(r.height)}`;
  });

/** Two readings half a second apart agree. */
async function rest(svg: Locator) {
  let last = '';
  await expect
    .poll(
      async () => {
        const now = await drawing(svg);
        const same = now === last;
        last = now;
        return same;
      },
      { intervals: [500] },
    )
    .toBe(true);
  return last;
}

/** Scrolls each plate to the middle and says what keeps it from being seen whole. */
const hidden = (dialog: Locator) =>
  dialog.evaluate((el) => {
    const faults: string[] = [];
    const meters = [...el.querySelectorAll('.dg-meter[data-device]')];
    for (const meter of meters) {
      const hit = meter.querySelector('.dg-hit')!;
      hit.scrollIntoView({ block: 'center', inline: 'center' });
      const r = hit.getBoundingClientRect();
      const points = [
        [r.left + r.width / 2, r.top + r.height / 2],
        [r.left + 4, r.top + 4],
        [r.right - 4, r.top + 4],
        [r.left + 4, r.bottom - 4],
        [r.right - 4, r.bottom - 4],
      ] as const;
      if (points.some(([x, y]) => document.elementFromPoint(x, y)?.closest('.dg-meter') !== meter))
        faults.push(meter.getAttribute('data-device')!);
    }
    return { meters: meters.length, faults };
  });

/** The line under the drawing: in the drawing's own part of the dialog, and nothing over it. */
const foot = (dialog: Locator) =>
  dialog.evaluate((el) => {
    const line = el.querySelector('.dg-foot')!;
    line.scrollIntoView({ block: 'center' });
    const r = line.getBoundingClientRect();
    const own = [0.02, 0.5, 0.98].every((at) =>
      line.contains(document.elementFromPoint(r.left + r.width * at, r.top + r.height / 2)),
    );
    const chart = el.querySelector('.m-chart')!.getBoundingClientRect();
    const table = el.querySelector('.m-table')!.getBoundingClientRect();
    return {
      own,
      outOfItsPart: Math.max(0, Math.round(r.bottom - chart.bottom)),
      tableOver: Math.max(0, Math.round(chart.bottom - table.top)),
    };
  });

/** The owner's rule on the sizes, and the smallest letter in px. */
const sizes = (svg: Locator) =>
  svg.evaluate((el: SVGSVGElement) => {
    const boxes = (q: string) => [...el.querySelectorAll(q)].map((e) => e.getBoundingClientRect());
    const plates = boxes('.dg-meter .dg-hit');
    const faults: string[] = [];
    const plate = plates[0]!;
    if (
      plates.some(
        (p) => Math.abs(p.width - plate.width) > 0.5 || Math.abs(p.height - plate.height) > 0.5,
      )
    )
      faults.push('plates of several sizes');
    for (const kind of ['utility', 'solar', 'generator'])
      for (const picture of boxes(`.dg-equipment[data-kind="${kind}"]`)) {
        const [w, h] = kind === 'utility' ? [1, 1] : [0.8, 0.7];
        if (plate.width > picture.width * w) faults.push(`plate too wide for ${kind}`);
        if (plate.height >= picture.height * h) faults.push(`plate too high for ${kind}`);
      }
    for (const t of el.querySelectorAll('text')) {
      const words = [...t.childNodes].filter((c) => c.nodeName !== 'title');
      if (
        !words
          .map((c) => c.textContent)
          .join('')
          .trim()
      )
        continue;
      const m = t.getScreenCTM()!;
      const px = parseFloat(getComputedStyle(t).fontSize) * Math.hypot(m.a, m.b);
      if (px < 8.99) faults.push(`"${t.textContent}" at ${px.toFixed(1)} px`);
    }
    return faults;
  });

test.describe('v2 one-line diagram, maximized', () => {
  for (const [plant, url] of Object.entries(PLANTS))
    for (const [w, h] of WINDOWS)
      test(`${plant} at ${w}x${h}`, async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        page.on('console', (m) => {
          if (m.type() === 'error') errors.push(m.text());
        });
        if (url.includes('fixture=')) await freezeMockupClock(page);
        await page.setViewportSize({ width: w, height: h });
        await page.goto(url);
        const behind = page.locator('.dg-ref .dg-svg > svg');
        await expect(behind.locator('.dg-meter').first()).toBeVisible();
        const before = await rest(behind);

        const opener = page.getByRole('button', { name: 'Maximize' });
        const dialog = page.getByRole('dialog');
        // opened and closed again, nothing done: the card behind is drawn as before
        await opener.click();
        await expect(dialog.locator('.dg-meter').first()).toBeAttached();
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(opener).toBeFocused();
        expect(await rest(behind)).toBe(before);

        await opener.click();
        const area = dialog.locator('.dg-area');
        const svg = dialog.locator('.dg-svg > svg');
        await expect(svg.locator('.dg-meter').first()).toBeAttached();
        const height = (l: Locator) => l.evaluate((el) => el.getBoundingClientRect().height);
        const least = h < LOW ? 260 : 0.4 * (await height(dialog.locator('.g-modal')));
        await expect.poll(() => height(area)).toBeGreaterThanOrEqual(least - 0.5);
        await rest(svg);

        const seen = await hidden(dialog);
        expect(seen.meters).toBeGreaterThan(0);
        expect(seen.faults, 'plates not wholly seen').toEqual([]);
        expect(await foot(dialog)).toEqual({ own: true, outOfItsPart: 0, tableOver: 0 });
        expect(await sizes(svg)).toEqual([]);

        const fit = dialog.getByRole('button', { name: 'Fit' });
        const width = () => svg.evaluate((el) => el.getBoundingClientRect().width);
        const fitted = await width();
        await dialog.getByRole('button', { name: '100%' }).click();
        const whole = await width();
        await dialog.getByRole('button', { name: 'Zoom in' }).click();
        await expect.poll(width).toBeGreaterThan(whole);
        await fit.click();
        await expect(fit).toHaveAttribute('aria-pressed', 'true');
        // as in the card, "Fit" after a zoom may come out a little under the first fit, never over it
        await expect.poll(width).toBeLessThanOrEqual(fitted + 0.5);
        expect(await width()).toBeGreaterThan(fitted * 0.95);

        const row = dialog.locator('.m-tbl tbody tr').first();
        await row.scrollIntoViewIfNeeded();
        await expect(row).toBeInViewport();

        const plate = svg.locator('.dg-meter[data-device] .dg-hit').first();
        await plate.scrollIntoViewIfNeeded();
        await plate.hover();
        await expect(dialog.locator('.dg-tip')).toBeVisible();

        // the window changes while it is open
        await page.setViewportSize({ width: w - 200, height: h - 40 });
        await rest(svg);
        await page.setViewportSize({ width: w, height: h });
        await rest(svg);

        await plate.click();
        await expect(page).toHaveURL(/\/diagrams\/device\//);
        expect(errors).toEqual([]);
      });
});

/** Turns the real wheel with the pointer where it is until nothing on the page moves any more. */
async function wheelDown(page: Page) {
  const places = () =>
    page.evaluate(() =>
      [document.scrollingElement!, ...document.querySelectorAll('.g-modal, .g-modal *')]
        .map((e) => Math.round(e.scrollTop))
        .join(),
    );
  let still = 0;
  for (let i = 0; i < 40 && still < 2; i += 1) {
    const before = await places();
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(250);
    still = (await places()) === before ? still + 1 : 0;
  }
  expect(still, 'the wheel comes to an end').toBe(2);
}

/** What of the Maximize table is in view now; the test scrolls nothing to find out. */
const tableEnd = (dialog: Locator) =>
  dialog.evaluate((el) => {
    const modal = el.closest('.g-modal') ?? el.querySelector('.g-modal') ?? el;
    const table = modal.querySelector('.m-table')!;
    const row = table.querySelector('tbody tr:last-child')!;
    const bottom = Math.min(innerHeight, modal.getBoundingClientRect().bottom) + 0.5;
    const top = Math.max(0, modal.getBoundingClientRect().top) - 0.5;
    const hit = (part: Element, y: number) => {
      const r = part.getBoundingClientRect();
      return [0.02, 0.5, 0.9].every((at) =>
        part.contains(document.elementFromPoint(r.left + r.width * at, y)),
      );
    };
    const r = row.getBoundingClientRect();
    const t = table.getBoundingClientRect();
    return {
      lastRowInside: r.top >= top && r.bottom <= bottom,
      lastRowSeen: hit(row, r.top + 2) && hit(row, r.bottom - 2),
      tableEndInside: t.bottom <= bottom,
      tableEndSeen: hit(table, t.bottom - 2),
      rowsBelow: Math.round(table.scrollHeight - table.clientHeight - table.scrollTop),
    };
  });

test.describe('v2 one-line diagram, maximized in a low window', () => {
  for (const plant of ['default', '30'] as const)
    test(`${plant} at 844x390: the wheel alone reaches the end of the table`, async ({ page }) => {
      await page.setViewportSize({ width: 844, height: 390 });
      await page.goto(PLANTS[plant]);
      await expect(page.locator('.dg-ref .dg-meter').first()).toBeAttached();
      await page.getByRole('button', { name: 'Maximize' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.locator('.dg-meter').first()).toBeAttached();
      await expect(dialog.locator('.m-tbl tbody tr').first()).toBeAttached();
      await rest(dialog.locator('.dg-svg > svg'));
      // as a person does: the pointer in the middle of the window, over the drawing, and the wheel turned
      // until it stops (the drawing scrolls first, then the dialog)
      await page.mouse.move(422, 195);
      await wheelDown(page);
      // then the pointer on what now shows of the table, and on with the wheel
      const table = (await dialog.locator('.m-table').boundingBox())!;
      const [from, to] = [Math.max(table.y, 0), Math.min(table.y + table.height, 370)];
      if (from < to) {
        await page.mouse.move(422, (from + to) / 2);
        await wheelDown(page);
      }
      expect(await tableEnd(dialog)).toEqual({
        lastRowInside: true,
        lastRowSeen: true,
        tableEndInside: true,
        tableEndSeen: true,
        rowsBelow: 0,
      });
    });
});
