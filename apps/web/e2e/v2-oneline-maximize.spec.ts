import { expect, test, type Locator, type Page } from '@playwright/test';
import { freezeMockupClock } from './support/clock';
import { proportions } from './support/ownerProportions';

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
/** The least height of the drawing, in every window. */
const LEAST = 260;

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

/**
 * As the dialog opens: the drawing's part is the whole window under the head, the table comes after it. The
 * figures are in px: what the part lacks to fill the window, and how much of the table already shows.
 */
const filled = (dialog: Locator) =>
  dialog.evaluate((el) => {
    const modal = el.querySelector('.g-modal') ?? el.closest('.g-modal') ?? el;
    const head = modal.querySelector('.m-head')!.getBoundingClientRect();
    const chart = modal.querySelector('.m-chart')!.getBoundingClientRect();
    const table = modal.querySelector('.m-table')!.getBoundingClientRect();
    const bottom = modal.getBoundingClientRect().bottom;
    return {
      short: Math.max(0, Math.round(bottom - chart.bottom)),
      under: Math.max(0, Math.round(head.bottom - chart.top)),
      table: Math.max(0, Math.round(bottom - table.top)),
    };
  });

/** Scrolled to the end: the head and its two buttons are still there, and nothing of the table is cut. */
const atEnd = (dialog: Locator) =>
  dialog.evaluate((el) => {
    const modal = el.querySelector('.g-modal') ?? el.closest('.g-modal') ?? el;
    modal.scrollTop = modal.scrollHeight;
    const top = modal.getBoundingClientRect().top;
    const head = modal.querySelector('.m-head')!.getBoundingClientRect();
    const table = modal.querySelector('.m-table')!;
    const reach = [...modal.querySelectorAll('.m-head button')].every((b) => {
      const r = b.getBoundingClientRect();
      return b.contains(
        document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) as Node,
      );
    });
    const result = {
      headAtTop: Math.abs(head.top - top - modal.clientTop) <= 1,
      buttons: reach,
      tableCut: table.scrollHeight - table.clientHeight,
      tableBelow: Math.max(
        0,
        Math.round(table.getBoundingClientRect().bottom - modal.getBoundingClientRect().bottom),
      ),
    };
    modal.scrollTop = 0;
    return result;
  });

/** The zoom buttons as they stand now: all of them on top, where a click would reach them. */
const zoomSeen = (dialog: Locator) =>
  dialog.evaluate((el) =>
    [...el.querySelectorAll('.dg-zoom button')].every((b) => {
      const r = b.getBoundingClientRect();
      return b.contains(
        document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) as Node,
      );
    }),
  );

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
    // inside a meter the owner's drawing gives the sizes (support/ownerProportions)
    for (const t of el.querySelectorAll<SVGTextElement>('text:not(.fp text)')) {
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
      // letters shrink with a drawing that "Fit" shows under 100 %
      const small = Math.min(1, el.getScreenCTM()!.a);
      if (px < 8.99 * small) faults.push(`"${t.textContent}" at ${px.toFixed(1)} px`);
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
        await expect.poll(() => height(area)).toBeGreaterThanOrEqual(LEAST - 0.5);
        await rest(svg);
        // the drawing has the window, less the head, the zoom buttons and the lines under it
        expect(await filled(dialog)).toEqual({ short: 0, under: 0, table: 0 });
        // the head, the zoom buttons, the two lines under the drawing (the held note is one of them)
        const others = 160;
        expect(await height(area)).toBeGreaterThanOrEqual(
          Math.max(LEAST, (await height(dialog.locator('.g-modal'))) - others) - 0.5,
        );
        expect(await atEnd(dialog)).toEqual({
          headAtTop: true,
          buttons: true,
          tableCut: 0,
          tableBelow: 0,
        });
        // the drawing moved up to its last line: its zoom buttons stay with it, under the head
        await dialog.locator('.dg-foot').evaluate((e) => e.scrollIntoView({ block: 'end' }));
        expect(await zoomSeen(dialog), 'zoom buttons').toBe(true);
        // and on, until the line under the drawing comes up to the head: the zoom buttons do not lie over it
        const covered = await dialog.locator('.dg-foot').evaluate((line) => {
          const modal = line.closest('.g-modal')!;
          const head = modal.querySelector('.m-head')!.getBoundingClientRect();
          modal.scrollTop += line.getBoundingClientRect().top - head.bottom;
          const r = line.getBoundingClientRect();
          return [0.02, 0.1, 0.5].filter(
            (at) =>
              !line.contains(
                document.elementFromPoint(r.left + r.width * at, r.top + r.height / 2),
              ),
          );
        });
        expect(covered, 'the line under the drawing').toEqual([]);
        await dialog.locator('.g-modal').evaluate((e) => (e.scrollTop = 0));

        const seen = await hidden(dialog);
        expect(seen.meters).toBeGreaterThan(0);
        expect(seen.faults, 'plates not wholly seen').toEqual([]);
        expect(await foot(dialog)).toEqual({ own: true, outOfItsPart: 0, tableOver: 0 });
        expect(await sizes(svg)).toEqual([]);
        expect(await proportions(svg)).toEqual([]);

        const fit = dialog.getByRole('button', { name: 'Fit' });
        const width = () => svg.evaluate((el) => el.getBoundingClientRect().width);
        const fitted = await width();
        await dialog.getByRole('button', { name: '100%' }).click();
        const whole = await width();
        await dialog.getByRole('button', { name: 'Zoom in' }).click();
        await expect.poll(width).toBeGreaterThan(whole);
        await fit.click();
        await expect(fit).toHaveAttribute('aria-pressed', 'true');
        // "Fit" after a zoom is the first fit again
        await expect.poll(async () => Math.abs((await width()) - fitted)).toBeLessThanOrEqual(0.5);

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

test.describe('v2 one-line diagram, maximized, on paper', () => {
  test('the dialog is not printed: the card behind it is', async ({ page }) => {
    await maximize(page, PLANTS.default);
    const dialog = page.getByRole('dialog');
    await page.emulateMedia({ media: 'print' });
    await expect(dialog).toBeHidden();
    await expect(page.locator('.dg-ref .dg-svg > svg')).toBeVisible();
    await page.emulateMedia({ media: 'screen' });
    await expect(dialog).toBeVisible();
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

/** Opens "Maximize" and waits for the drawing to rest. */
async function maximize(page: Page, url: string) {
  await page.goto(url);
  await expect(page.locator('.dg-ref .dg-meter').first()).toBeAttached();
  await page.getByRole('button', { name: 'Maximize' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.dg-meter').first()).toBeAttached();
  await expect(dialog.locator('.m-tbl tbody tr').first()).toBeAttached();
  await rest(dialog.locator('.dg-svg > svg'));
  return dialog;
}

const END = {
  lastRowInside: true,
  lastRowSeen: true,
  tableEndInside: true,
  tableEndSeen: true,
  rowsBelow: 0,
};

test.describe('v2 one-line diagram, maximized, the wheel', () => {
  for (const [w, h] of [
    [1920, 1080],
    [1366, 768],
    [844, 390],
  ] as const)
    for (const plant of ['default', '30'] as const)
      test(`${plant} at ${w}x${h}: the wheel over the drawing reaches the end of the table`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: w, height: h });
        const dialog = await maximize(page, PLANTS[plant]);
        // as a person does: the pointer over the drawing and the wheel turned until it stops; the pointer stays
        const area = (await dialog.locator('.dg-area').boundingBox())!;
        await page.mouse.move(w / 2, Math.min(area.y + area.height / 2, h - 30));
        await wheelDown(page);
        expect(await tableEnd(dialog)).toEqual(END);
      });
});
