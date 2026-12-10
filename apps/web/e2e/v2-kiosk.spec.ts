import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './support/test';
import { freezeMockupClock } from './support/clock';

// K4: kiosk mode on the redesign dashboards: /dashboards/<folder>/<item>?kiosk=1
test.use({ ui: 'v2' });

const PAGE = '/dashboards/plant-energy/summary';
const KIOSK = `${PAGE}?kiosk=1`;

test.describe('kiosk mode', () => {
  test('no top bar and no library, the dashboard still shows', async ({ page }) => {
    await page.goto(KIOSK);
    await expect(page.locator('#content')).toBeVisible();
    await expect(page.locator('#topbar')).toHaveCount(0);
    await expect(page.locator('#library')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Exit kiosk' })).toBeVisible();
  });

  test('without the parameter the shell is unchanged', async ({ page }) => {
    await page.goto(PAGE);
    await expect(page.locator('#topbar')).toBeVisible();
    await expect(page.locator('#library')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Exit kiosk' })).toHaveCount(0);
  });

  test('the cursor is hidden after 5 s of stillness and comes back on movement', async ({
    page,
  }) => {
    await page.goto(KIOSK);
    const cursor = () => page.locator('#content').evaluate((el) => getComputedStyle(el).cursor);
    await expect(page.locator('#content')).toBeVisible();
    await page.clock.runFor(4000);
    expect(await cursor()).not.toBe('none');
    await page.clock.runFor(1500);
    await expect.poll(cursor).toBe('none');
    await page.mouse.move(200, 200);
    await expect.poll(cursor).not.toBe('none');
  });

  test('Exit kiosk is focusable and labelled; it removes the parameter', async ({ page }) => {
    await page.goto(`${KIOSK}&x=1`);
    const exit = page.getByRole('button', { name: 'Exit kiosk' });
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
    await expect(page.getByRole('button', { name: 'Exit kiosk' })).toBeVisible();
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
    await page.goto(`${KIOSK}&rotate=plant-energy/summary,operations/live&every=30`);
    await expect(page.locator('#content')).toBeVisible();
    await page.clock.runFor(31_000);
    await expect.poll(() => new URL(page.url()).pathname).toBe('/dashboards/operations/live');
    expect(new URL(page.url()).searchParams.get('kiosk')).toBe('1');
    await expect(page.locator('#topbar')).toHaveCount(0);
    await page.clock.runFor(31_000);
    await expect.poll(() => new URL(page.url()).pathname).toBe(PAGE);
  });

  test('every is clamped to 30-600 with a visible note', async ({ page }) => {
    await page.goto(`${KIOSK}&rotate=summary,annual&every=5`);
    await expect(page.getByRole('status').filter({ hasText: 'using 30 s' })).toBeVisible();
    await page.clock.runFor(10_000);
    expect(new URL(page.url()).pathname).toBe(PAGE);
    await page.clock.runFor(21_000);
    await expect.poll(() => new URL(page.url()).pathname).toBe('/dashboards/plant-energy/annual');
  });

  for (const [w, h] of [
    [1920, 1080],
    [1366, 768],
  ] as const) {
    test(`axe is clean at ${w}px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(KIOSK);
      await expect(page.getByRole('button', { name: 'Exit kiosk' })).toBeVisible();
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
      const wrapped = await page.evaluate(() =>
        [...document.querySelectorAll('#topbar .tab')]
          .filter((a) => a.getBoundingClientRect().height > 40)
          .map((a) => a.textContent),
      );
      expect(wrapped, 'tab labels that wrap').toEqual([]);
    });
  }
});
