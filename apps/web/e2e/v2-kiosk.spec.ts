import AxeBuilder from '@axe-core/playwright';
import { E2E_NOW, expect, test, type Page } from './support/test';
import { freezeMockupClock } from './support/clock';
import { FORCE_WRAP_CSS, wrappedTabs } from './support/wrap';

// K4: kiosk mode on the redesign dashboards: /dashboards/<folder>/<item>?kiosk=1
test.use({ ui: 'v2' });

const PAGE = '/dashboards/plant-energy/summary';
const KIOSK = `${PAGE}?kiosk=1`;
const exitButton = (page: Page) => page.getByRole('button', { name: 'Exit kiosk' });

/**
 * Open a kiosk page on a paused clock and let it run in 200 ms steps until the page is up. Nothing ticks by
 * itself, so a later `runFor(n)` is exactly n ms after the kiosk timers started (within one 200 ms step).
 */
async function openFrozen(page: Page, url: string): Promise<void> {
  await page.clock.pauseAt(new Date(E2E_NOW.getTime() + 1000));
  await page.goto(url);
  await expect
    .poll(
      async () => {
        await page.clock.runFor(200);
        return exitButton(page).isVisible();
      },
      { timeout: 30_000 },
    )
    .toBe(true);
}

test.describe('kiosk mode', () => {
  test('no top bar, no library, only the status strip; the dashboard still shows', async ({
    page,
  }) => {
    await page.goto(KIOSK);
    await expect(page.locator('#content')).toBeVisible();
    await expect(page.locator('#topbar')).toHaveCount(0);
    await expect(page.locator('#library')).toBeHidden();
    await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
    await expect(exitButton(page)).toBeVisible();
    const strip = page.locator('.kiosk-chrome');
    await expect(strip.getByRole('group', { name: 'Active alarms by priority' })).toBeVisible();
    await expect(strip.getByLabel(/data health/)).toBeVisible();
    await expect(strip.locator('.tb-clock')).toBeVisible();
  });

  test('without the parameter the shell is unchanged', async ({ page }) => {
    await page.goto(PAGE);
    await expect(page.locator('#topbar')).toBeVisible();
    await expect(page.locator('#library')).toBeVisible();
    await expect(exitButton(page)).toHaveCount(0);
  });

  test('the cursor is hidden after 5 s of stillness and comes back on movement', async ({
    page,
  }) => {
    await openFrozen(page, KIOSK);
    const cursor = () => page.locator('#content').evaluate((el) => getComputedStyle(el).cursor);
    await page.clock.runFor(3700);
    expect(await cursor()).not.toBe('none');
    await page.clock.runFor(1500);
    await expect.poll(cursor).toBe('none');
    await page.mouse.move(200, 200);
    await expect.poll(cursor).not.toBe('none');
  });

  test('Exit kiosk is focusable and labelled; it removes the parameter', async ({ page }) => {
    await page.goto(`${KIOSK}&x=1`);
    const exit = exitButton(page);
    await exit.focus();
    await expect(exit).toBeFocused();
    await exit.click();
    await expect(page.locator('#topbar')).toBeVisible();
    const u = new URL(page.url());
    expect(u.pathname).toBe(PAGE);
    expect(u.searchParams.has('kiosk')).toBe(false);
    expect(u.searchParams.get('x')).toBe('1');
  });

  test('Esc returns without the parameter', async ({ page }) => {
    await page.goto(`${KIOSK}&rotate=summary,annual&every=45`);
    await expect(exitButton(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#topbar')).toBeVisible();
    expect(new URL(page.url()).search).toBe('');
  });

  test('kiosk is only for dashboards', async ({ page }) => {
    await page.goto('/alarms/active?kiosk=1');
    await expect(page.locator('#topbar')).toBeVisible();
  });

  test('rotate advances to the next dashboard every N seconds and keeps kiosk on', async ({
    page,
  }) => {
    await openFrozen(page, `${KIOSK}&rotate=plant-energy/summary,operations/live&every=30`);
    await page.clock.runFor(30_500);
    await expect.poll(() => new URL(page.url()).pathname).toBe('/dashboards/operations/live');
    expect(new URL(page.url()).searchParams.get('kiosk')).toBe('1');
    await expect(page.locator('#topbar')).toHaveCount(0);
    await page.clock.runFor(30_500);
    await expect.poll(() => new URL(page.url()).pathname).toBe(PAGE);
  });

  test('mixed bare and full ids resolve against the folder kiosk started in', async ({ page }) => {
    await openFrozen(page, `${KIOSK}&rotate=summary,operations/live,annual&every=30`);
    const path = () => new URL(page.url()).pathname;
    await page.clock.runFor(30_500);
    await expect.poll(path).toBe('/dashboards/operations/live');
    await page.clock.runFor(30_500);
    // "annual" is a bare id: plant-energy/annual, not operations/annual
    await expect.poll(path).toBe('/dashboards/plant-energy/annual');
  });

  test('every is clamped to 30-600 with a visible note', async ({ page }) => {
    await openFrozen(page, `${KIOSK}&rotate=summary,annual&every=5`);
    await expect(page.getByRole('status').filter({ hasText: 'using 30 s' })).toBeVisible();
    await page.clock.runFor(10_000);
    expect(new URL(page.url()).pathname).toBe(PAGE);
    await page.clock.runFor(21_000);
    await expect.poll(() => new URL(page.url()).pathname).toBe('/dashboards/plant-energy/annual');
  });

  test('a rotate list with fewer than 2 valid entries says so', async ({ page }) => {
    await page.goto(`${KIOSK}&rotate=summary,<bad>`);
    await expect(
      page.getByRole('status').filter({ hasText: 'Rotation needs at least 2 dashboards' }),
    ).toBeVisible();
  });

  test('wall screen recovers on its own when the server was down at load', async ({ page }) => {
    // The dashboard document is refused twice (the first try and react-query's one retry), then the server is back.
    await page.addInitScript(() =>
      sessionStorage.setItem('ems.mock.fail', '/library/items/|503|2'),
    );
    await page.clock.pauseAt(new Date(E2E_NOW.getTime() + 1000));
    await page.goto(KIOSK);
    const retrying = page.getByText('Cannot reach the server, retrying');
    await expect
      .poll(
        async () => {
          await page.clock.runFor(500);
          return retrying.isVisible();
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    await expect(page.getByText('Dashboard not found')).toHaveCount(0);
    // No click, no reload: the 30 s retry brings the dashboard back.
    await expect
      .poll(
        async () => {
          await page.clock.runFor(5000);
          return page.locator('#content .gx-grid, #content .gadget').first().isVisible();
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    await expect(retrying).toHaveCount(0);
  });

  for (const [w, h] of [
    [1920, 1080],
    [3840, 2160],
  ] as const) {
    test(`#content has no scrollbar and the strip is readable at ${w}x${h}`, async ({ page }) => {
      await freezeMockupClock(page);
      await page.setViewportSize({ width: w, height: h });
      await page.goto(KIOSK);
      await expect(exitButton(page)).toBeVisible();
      await expect(page.locator('#content')).toBeVisible();
      await page.waitForLoadState('networkidle');
      const m = await page.locator('#content').evaluate((el) => ({
        v: el.scrollHeight - el.clientHeight,
        h: el.scrollWidth - el.clientWidth,
      }));
      expect(m.v, 'vertical scrollbar (px)').toBeLessThanOrEqual(0);
      expect(m.h, 'horizontal scrollbar (px)').toBeLessThanOrEqual(0);
      const doc = await page.evaluate(() => ({
        v: document.documentElement.scrollHeight - window.innerHeight,
        h: document.documentElement.scrollWidth - window.innerWidth,
      }));
      expect(doc.v, 'page vertical overflow (px)').toBeLessThanOrEqual(0);
      expect(doc.h, 'page horizontal overflow (px)').toBeLessThanOrEqual(0);
      const exit = await exitButton(page).evaluate((el) => ({
        font: parseFloat(getComputedStyle(el).fontSize),
        height: el.getBoundingClientRect().height,
      }));
      // Not tiny on a 4K wall screen: text at least 24 px and a button at least 44 px tall.
      if (w >= 3840) {
        expect(exit.font).toBeGreaterThanOrEqual(24);
        expect(exit.height).toBeGreaterThanOrEqual(44);
      } else {
        expect(exit.font).toBeGreaterThanOrEqual(13);
      }
    });
  }

  for (const [w, h] of [
    [1920, 1080],
    [1366, 768],
    [3840, 2160],
  ] as const) {
    test(`axe is clean at ${w}px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(KIOSK);
      await expect(exitButton(page)).toBeVisible();
      // the exit button is drawn before the dashboard: axe would find no heading yet
      await expect(page.locator('h1').first()).toBeAttached();
      const res = await new AxeBuilder({ page }).analyze();
      expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
    });
  }
});

// Folded in from #183: at 1100-1180 px no top-bar tab label may wrap.
test.describe('top bar tab labels at 1100-1180 px', () => {
  for (const w of [1100, 1140, 1180]) {
    test(`no tab label wraps at ${w}px`, async ({ page }) => {
      await freezeMockupClock(page);
      await page.setViewportSize({ width: w, height: 768 });
      await page.goto(PAGE);
      await expect(page.locator('#topbar')).toBeVisible();
      expect(await wrappedTabs(page), 'tab labels that wrap or are squeezed').toEqual([]);
    });
  }

  test('the wrap check does fail when labels are forced to wrap (negative case)', async ({
    page,
  }) => {
    await freezeMockupClock(page);
    await page.setViewportSize({ width: 1180, height: 768 });
    await page.goto(PAGE);
    await expect(page.locator('#topbar')).toBeVisible();
    await page.addStyleTag({ content: FORCE_WRAP_CSS });
    expect((await wrappedTabs(page)).length).toBeGreaterThan(0);
  });
});
