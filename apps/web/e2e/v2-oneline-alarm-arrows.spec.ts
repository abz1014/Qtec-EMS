import { expect, test, type Locator, type Page } from '@playwright/test';

// The arrows of the voltage alarm box bring the marked meter into view; nothing else moves the drawing.
// And no alarm note under a plate is cut.

// a browser of its own: the headless one hides every scroll bar unless told not to
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

interface Hooks {
  __qtecMock: { setFault: (id: string, f: string) => void };
}

const meters = (root: Locator | Page) => root.locator('.dg-ref .dg-meter[data-device]');

const idOf = async (page: Page, name: string) => {
  const meter = page.locator('.dg-ref .dg-meter', {
    has: page.locator(`.dg-hit[aria-label^="${name}:"]`),
  });
  return (await meter.getAttribute('data-device'))!;
};

/** The arrows are for a drawing that does not all show: 100 %, not the shrunk "Fit". */
const atHundred = (root: Locator) => root.getByRole('button', { name: '100%' }).click();

/** Raises a voltage alarm and waits until the box counts it. */
async function raise(page: Page, id: string, count: number) {
  await page.evaluate(
    (id) => (window as unknown as Hooks).__qtecMock.setFault(id, 'undervoltage'),
    id,
  );
  await expect(page.locator('.dg-ref .dg-nav-cnt')).toContainText(`of ${count}`, {
    timeout: 30_000,
  });
  // the box may take its own row
  await page.waitForTimeout(1000);
}

const scrollOf = (root: Locator) =>
  root.locator('.dg-area').evaluate((a) => `${a.scrollLeft},${a.scrollTop}`);

const toCorner = async (root: Locator) => {
  await root.locator('.dg-area').evaluate((a) => a.scrollTo(0, 0));
  await root.page().waitForTimeout(500);
};

/** The meter with `id`, plate, ring and note: all of it inside the drawing's view, and nothing over its plate. */
const view = (root: Locator, id: string) =>
  root.evaluate((el, id) => {
    const area = el.querySelector('.dg-area')!;
    const meter = area.querySelector(`.dg-meter[data-device="${id}"]`)!;
    const v = area.getBoundingClientRect();
    const r = meter.getBoundingClientRect();
    const hit = meter.querySelector('.dg-hit')!.getBoundingClientRect();
    return {
      marked: meter.classList.contains('hl'),
      note: !!meter.querySelector('.dg-status'),
      whole:
        r.left >= v.left - 1 &&
        r.top >= v.top - 1 &&
        r.right <= v.left + area.clientWidth + 1 &&
        r.bottom <= v.top + area.clientHeight + 1 &&
        r.right <= innerWidth + 1 &&
        r.bottom <= innerHeight + 1,
      clear: [
        [hit.left + 4, hit.top + 4],
        [hit.right - 4, hit.top + 4],
        [hit.left + 4, hit.bottom - 4],
        [hit.right - 4, hit.bottom - 4],
      ].every(([x, y]) => meter.contains(document.elementFromPoint(x!, y!))),
    };
  }, id);

const SEEN = { marked: true, note: true, whole: true, clear: true };

const older = (root: Locator) => root.getByRole('button', { name: 'Older voltage alarm' });
const newer = (root: Locator) => root.getByRole('button', { name: 'Newer voltage alarm' });

/** After a press: the meter is seen, the focus is still on the arrow, also where the list ends there. */
async function arrived(root: Locator, id: string, arrow: Locator, last: boolean) {
  await expect.poll(() => view(root, id)).toEqual(SEEN);
  await expect(arrow).toBeFocused();
  if (last) await expect(arrow).toHaveAttribute('aria-disabled', 'true');
  else await expect(arrow).toBeEnabled();
}

test.describe('v2 one-line diagram, the arrows of the voltage alarm box', () => {
  test('bring the marked meter into view, in the card and maximized, and nothing else moves it', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/diagrams/one-line?ui=v2&plant=30');
    await expect(meters(page)).toHaveCount(30);
    const card = page.locator('.dg-ref');
    await atHundred(card);
    const near = await idOf(page, 'Grid Incomer');
    const far = await idOf(page, 'Forklift Chargers');
    const third = await idOf(page, 'Stenter');

    await raise(page, near, 1);
    await toCorner(card);
    // a new alarm, newest and therefore marked, without a press
    await raise(page, far, 2);
    expect(await scrollOf(card), 'a new alarm').toBe('0,0');
    expect(await view(card, far)).toMatchObject({ marked: true, whole: false });
    expect(await view(card, near)).toMatchObject({ whole: true });
    // live values without a press
    const values = () => card.locator('[data-testid^="dg-kw-"]').allTextContents();
    const before = (await values()).join();
    await expect.poll(async () => (await values()).join(), { timeout: 20_000 }).not.toBe(before);
    expect(await scrollOf(card), 'live values').toBe('0,0');

    // the mouse: a meter that is wholly in view already is not moved to
    await older(card).click();
    await arrived(card, near, older(card), true);
    expect(await scrollOf(card), 'already in view').toBe('0,0');
    await newer(card).click();
    await arrived(card, far, newer(card), true);
    expect(await scrollOf(card)).not.toBe('0,0');

    // the keyboard
    await toCorner(card);
    await older(card).focus();
    await page.keyboard.press('Enter');
    await arrived(card, near, older(card), true);
    expect(await scrollOf(card), 'already in view, keyboard').toBe('0,0');
    await newer(card).focus();
    await page.keyboard.press('Space');
    await arrived(card, far, newer(card), true);

    // another alarm arrives: the drawing stays where the person left it
    await toCorner(card);
    await raise(page, third, 3);
    expect(await scrollOf(card), 'a third alarm').toBe('0,0');

    // maximized: newest first is third, far, near
    await page.getByRole('button', { name: 'Maximize' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('.dg-meter[data-device]')).toHaveCount(30);
    await expect(dialog.locator('.dg-nav-cnt')).toContainText('of 3');
    await atHundred(dialog);
    await page.waitForTimeout(1500);
    await toCorner(dialog);
    expect(await view(dialog, far)).toMatchObject({ whole: false });
    await older(dialog).click();
    await arrived(dialog, far, older(dialog), false);
    await older(dialog).click();
    await arrived(dialog, near, older(dialog), true);
    await newer(dialog).focus();
    await page.keyboard.press('Enter');
    await arrived(dialog, far, newer(dialog), false);
    expect(errors).toEqual([]);
  });

  for (const where of ['card', 'maximized'] as const)
    test(`in a low window the marked meter comes into the window too (${where})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1366, height: 360 });
      await page.goto('/diagrams/one-line?ui=v2&plant=30');
      await expect(meters(page)).toHaveCount(30);
      const near = await idOf(page, 'Grid Incomer');
      const far = await idOf(page, 'Forklift Chargers');
      await raise(page, near, 1);
      await raise(page, far, 2);
      let root = page.locator('.dg-ref');
      await atHundred(root);
      if (where === 'maximized') {
        await page.getByRole('button', { name: 'Maximize' }).click();
        root = page.getByRole('dialog');
        await expect(root.locator('.dg-nav-cnt')).toContainText('of 2');
        await atHundred(root);
        await page.waitForTimeout(1500);
      }
      // the arrow box in the window, as a person has it who presses an arrow
      await older(root).scrollIntoViewIfNeeded();
      await older(root).click();
      await newer(root).click();
      await expect(newer(root)).toBeFocused();
      const v = await view(root, far);
      const box = await root.getByTestId('dg-nav').boundingBox();
      expect(v).toEqual(SEEN);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.height).toBeLessThanOrEqual(360);
    });
});

/** A maximized drawing of the 30-meter plant with alarms on two meters far apart. */
async function maximized(page: Page, height: number) {
  await page.setViewportSize({ width: 1366, height });
  await page.goto('/diagrams/one-line?ui=v2&plant=30');
  await expect(meters(page)).toHaveCount(30);
  const near = await idOf(page, 'Grid Incomer');
  const far = await idOf(page, 'Forklift Chargers');
  await raise(page, near, 1);
  await raise(page, far, 2);
  await page.getByRole('button', { name: 'Maximize' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.dg-nav-cnt')).toContainText('of 2');
  await atHundred(dialog);
  await page.waitForTimeout(1500);
  return { dialog, near, far };
}

/** The dialog (not the drawing) scrolled to `top`; answers where it then stands. */
const scrollDialog = (dialog: Locator, top: number) =>
  dialog.evaluate(async (el, top) => {
    const modal = el.closest('.g-modal') ?? el.querySelector('.g-modal') ?? el;
    modal.scrollTop = top;
    await new Promise((done) => setTimeout(done, 200));
    return modal.scrollTop;
  }, top);

const dialogAt = (dialog: Locator) =>
  dialog.evaluate((el) => (el.closest('.g-modal') ?? el.querySelector('.g-modal') ?? el).scrollTop);

/** How far the element is below the head's lower edge (negative: under the head). */
const belowHead = (target: Locator) =>
  target.evaluate((el) => {
    const head = el.closest('.g-modal')!.querySelector('.m-head')!.getBoundingClientRect();
    return el.getBoundingClientRect().top - head.bottom;
  });

test.describe('v2 one-line diagram, maximized and scrolled down', () => {
  for (const [height, down] of [
    [768, 40],
    [768, 100],
    [768, 150],
    [360, 40],
    [360, 100],
    [360, 150],
  ] as const)
    test(`at ${height}px, scrolled ${down}px: the arrows show the meter clear of the head`, async ({
      page,
    }) => {
      const { dialog, near, far } = await maximized(page, height);
      // the drawing stands at its other end each time, so that it has to scroll the meter in from that side
      for (const [arrow, id, drawingAt] of [
        [older(dialog), near, 1e5],
        [newer(dialog), far, 0],
      ] as const) {
        await arrow.focus();
        await dialog.locator('.dg-area').evaluate((a, y) => a.scrollTo(0, y), drawingAt);
        expect(await scrollDialog(dialog, down)).toBe(down);
        // by the keyboard: the arrow keeps the focus, also where the head hides it, and nothing scrolls for Enter
        await page.keyboard.press('Enter');
        await page.waitForTimeout(800);
        await expect.poll(() => view(dialog, id)).toEqual(SEEN);
        expect(
          await belowHead(dialog.locator(`.dg-meter[data-device="${id}"]`)),
        ).toBeGreaterThanOrEqual(-1);
      }
    });

  for (const height of [768, 360])
    test(`at ${height}px: where the drawing is at its end, the dialog scrolls for the arrow's meter`, async ({
      page,
    }) => {
      // the arrow has the focus, the person has scrolled the dialog far down with the wheel and presses Enter:
      // the drawing stands at its start and cannot bring its first row down
      const { dialog, near } = await maximized(page, height);
      await older(dialog).focus();
      await dialog.locator('.dg-area').evaluate((a) => a.scrollTo(0, 0));
      expect(await scrollDialog(dialog, 260)).toBe(260);
      await page.keyboard.press('Enter');
      await expect.poll(() => view(dialog, near)).toEqual(SEEN);
      expect(await dialogAt(dialog)).toBeLessThan(260);
      expect(
        await belowHead(dialog.locator(`.dg-meter[data-device="${near}"]`)),
      ).toBeGreaterThanOrEqual(-1);
    });

  test('what the browser scrolls to stops under the head, not behind it', async ({ page }) => {
    const { dialog } = await maximized(page, 360);
    const foot = dialog.locator('.dg-foot');
    await foot.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    expect(await dialogAt(dialog)).toBeGreaterThan(0);
    expect(await belowHead(foot)).toBeGreaterThanOrEqual(-1);
  });

  for (const height of [768, 360])
    test(`at ${height}px: a plate reached with Shift+Tab does not stop under the head`, async ({
      page,
    }) => {
      const { dialog } = await maximized(page, height);
      // the last plate of the tab order, with its top just under the head
      const last = dialog.locator('.dg-hit').last();
      await last.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      const under = (await dialogAt(dialog)) + (await belowHead(last)) + 30;
      await older(dialog).focus();
      await scrollDialog(dialog, under);
      expect(await belowHead(last)).toBeLessThan(0);
      await page.keyboard.press('Shift+Tab');
      await expect(last).toBeFocused();
      await page.waitForTimeout(500);
      expect(await belowHead(last)).toBeGreaterThanOrEqual(-1);
      // and back from the table, step by step
      await dialog.locator('.m-table th, .m-table td').first().click();
      for (let i = 0; i < 12; i++) {
        await page.keyboard.press('Shift+Tab');
        await page.waitForTimeout(200);
        const focused = page.locator(':focus');
        const inDrawing = await focused.evaluate((el) => !!el.closest('.m-chart'));
        if (inDrawing) expect(await belowHead(focused), `step ${i}`).toBeGreaterThanOrEqual(-1);
      }
    });
});

test.describe('v2 one-line diagram, alarm notes under the plates', () => {
  for (const plant of ['default', 'image', '20', '30'])
    for (const [w, h] of [
      [1920, 1080],
      [1366, 768],
    ] as const)
      test(`plant=${plant} at ${w}px: no note of an alarm is cut`, async ({ page }) => {
        await page.setViewportSize({ width: w, height: h });
        await page.goto(`/diagrams/one-line?ui=v2${plant === 'default' ? '' : `&plant=${plant}`}`);
        await expect(meters(page).first()).toBeVisible();
        // the practice plants start with a meter in low power factor alarm: it gets no voltage alarm, which
        // would lead over it
        const powerFactor = page.locator('.dg-ref .dg-meter', {
          has: page.locator('.dg-status', { hasText: /^(Power factor|PF) / }),
        });
        if (plant === '20' || plant === '30') await expect(powerFactor).toHaveCount(1);
        const skip = await powerFactor.evaluateAll((els) =>
          els.map((e) => e.getAttribute('data-device')!),
        );
        const ids = await meters(page).evaluateAll(
          (els, skip) =>
            els.map((e) => e.getAttribute('data-device')!).filter((id) => !skip.includes(id)),
          skip,
        );
        await page.evaluate(
          (ids) =>
            ids.forEach((id) =>
              (window as unknown as Hooks).__qtecMock.setFault(id, 'undervoltage'),
            ),
          ids,
        );
        const notes = () => page.locator('.dg-ref .dg-status').allTextContents();
        await expect
          .poll(async () => (await notes()).filter((t) => t.startsWith('Voltage')).length, {
            timeout: 30_000,
          })
          .toBeGreaterThan(ids.length / 2);
        expect((await notes()).filter((t) => t.includes('…'))).toEqual([]);
        await expect(powerFactor).toHaveCount(skip.length);
      });
});

test.describe('v2 one-line diagram, the arrows in a window too low for the meter and the box', () => {
  for (const [width, height, where] of [
    [844, 390, 'card'],
    [932, 430, 'card'],
    [844, 390, 'maximized'],
  ] as const)
    for (const zoom of ['Fit', '100%'] as const)
      test(`the meter wins at ${width}x${height} (${where}, ${zoom}), first press and later ones`, async ({
        page,
      }) => {
        test.setTimeout(150_000);
        await page.setViewportSize({ width, height });
        await page.goto('/diagrams/one-line?ui=v2&plant=30');
        await expect(meters(page)).toHaveCount(30);
        const near = await idOf(page, 'Grid Incomer');
        // the lowest meter that answers (a fault raises no alarm on one that does not): the drawing's own scroll ends
        // before it is in the window
        const far = await page
          .locator('.dg-ref')
          .evaluate((el) =>
            [...el.querySelectorAll('.dg-meter[data-device]:not(.off)')]
              .reduce((low, m) =>
                m.getBoundingClientRect().bottom > low.getBoundingClientRect().bottom ? m : low,
              )
              .getAttribute('data-device')!,
          );
        const third = await idOf(page, 'Stenter');
        await raise(page, near, 1);
        await raise(page, far, 2);
        await raise(page, third, 3);
        let root = page.locator('.dg-ref');
        if (where === 'maximized') {
          await page.getByRole('button', { name: 'Maximize' }).click();
          root = page.getByRole('dialog');
          await expect(root.locator('.dg-nav-cnt')).toContainText('of 3');
        }
        await root.getByRole('button', { name: zoom }).click();
        await page.waitForTimeout(1500);
        // newest first: third, far, near. The arrow box at the window's lower edge, the worst place for a meter
        // under it; then keys only, so that nothing but a press moves the page
        await older(root).evaluate((b: HTMLElement) => {
          b.scrollIntoView({ block: 'end' });
          b.focus({ preventScroll: true });
        });
        await page.keyboard.press('Enter');
        await arrived(root, far, older(root), false);
        await page.keyboard.press('Enter');
        await arrived(root, near, older(root), true);
        await newer(root).evaluate((b: HTMLElement) => b.focus({ preventScroll: true }));
        await page.keyboard.press('Enter');
        await arrived(root, far, newer(root), false);
        await page.keyboard.press('Space');
        await arrived(root, third, newer(root), true);
      });
});
