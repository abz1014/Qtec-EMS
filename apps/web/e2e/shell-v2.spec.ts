import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { UI_V2 } from '../src/app/uiFlags';
import { settle, watchPage } from './support/watch';

// The redesign shell is the default since the cutover. `?ui=v1` (kept in sessionStorage) opens the legacy screens and
// `?ui=reset` restores the default.
const V2_ROUTES: [string, string][] = [
  ['/whats-new', "What's New"],
  ['/dashboards/plant-energy/summary?ui=v2', 'Plant Summary'],
  ['/dashboards/operations/pq', 'Power Quality Overview'],
  ['/diagrams/one-line', 'One-line Diagram'],
  ['/diagrams/device/mtr-10', 'Meter mtr-10'],
  ['/trends/site-load', 'Site Load'],
  ['/alarms/unacked', 'Unacknowledged'],
  ['/reports/demand-mdi', 'Demand / MDI'],
];

test.describe('redesign shell', () => {
  test('renders every new route with the final heading and no console noise', async ({ page }) => {
    const seen = watchPage(page);
    await page.goto('/dashboards/plant-energy/summary?ui=v2');
    for (const [path, heading] of V2_ROUTES) {
      await page.goto(path);
      await settle(page);
      await expect(page.getByTestId('shell-v2')).toBeVisible();
      await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText(heading);
    }
    expect(seen.consoleEntries, 'console errors/warnings').toEqual([]);
    expect(seen.networkEntries, 'failed requests').toEqual([]);
  });

  test('with no query each top tab follows its flag; ?ui=v1 opens the old page and persists; ?ui=reset restores', async ({
    page,
  }) => {
    // [path, flag, where the redesign lands]; a tab whose flag is off (a per-tab rollback) must open the legacy page.
    const tabs: [string, keyof typeof UI_V2, string][] = [
      ['/dashboards', 'dashboards', '/dashboards/plant-energy/summary'],
      ['/diagrams', 'diagrams', '/diagrams/one-line'],
      ['/trends', 'trends', '/trends/site-load'],
      ['/alarms/active', 'alarms', '/alarms/active'],
      ['/reports', 'reports', '/reports/energy-usage'],
      ['/saved-reports', 'saved-reports', '/saved-reports'],
      ['/setup', 'setup', '/setup'],
    ];
    for (const [from, flag, to] of tabs) {
      await page.goto(from);
      if (UI_V2[flag]) {
        await expect(page.getByTestId('shell-v2'), from).toBeVisible();
        await expect(page, from).toHaveURL(new RegExp(`${to}$`));
      } else {
        await expect(page.getByTestId('shell-v2'), from).toHaveCount(0);
      }
    }
    await page.goto('/dashboards?ui=v1');
    await expect(page.getByTestId('shell-v2')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Plant Summary');
    // The override persists for the browser tab: a later navigation with no query stays on v1.
    await page.goto('/alarms/active');
    await expect(page.getByTestId('shell-v2')).toHaveCount(0);
    await page.goto('/dashboards?ui=reset');
    if (UI_V2.dashboards) {
      await expect(page.getByTestId('shell-v2')).toBeVisible();
      await expect(page).toHaveURL(/\/dashboards\/plant-energy\/summary/);
    } else {
      await expect(page.getByTestId('shell-v2')).toHaveCount(0);
    }
  });

  test('top tabs and library navigate between real paths', async ({ page }) => {
    await page.goto('/trends/site-load?ui=v2');
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav.getByRole('link', { name: 'TRENDS' })).toHaveAttribute('aria-current', 'page');
    await nav.getByRole('link', { name: 'ALARMS' }).click();
    await expect(page).toHaveURL(/\/alarms\/active$/);
    await page.getByRole('link', { name: /By Priority/ }).click();
    await expect(page).toHaveURL(/\/alarms\/priority$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('By Priority');
    // Back to Trends returns to where Trends was left.
    await nav.getByRole('link', { name: 'TRENDS' }).click();
    await expect(page).toHaveURL(/\/trends\/site-load(\?|$)/);
  });

  test('library collapses to a 44 px rail and stays collapsed (user action only)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/dashboards/plant-energy/summary?ui=v2');
    const lib = page.locator('#library');
    expect((await lib.boundingBox())!.width).toBe(250);
    await page.getByRole('button', { name: 'Collapse library panel' }).click();
    await expect.poll(async () => (await lib.boundingBox())!.width).toBe(44);
    await page.reload();
    expect((await lib.boundingBox())!.width).toBe(44);
    await page.getByRole('button', { name: 'Expand library panel' }).click();
    await expect.poll(async () => (await lib.boundingBox())!.width).toBe(250);
  });

  for (const [w, h] of [
    [1920, 1080],
    [1366, 768],
    [390, 844],
  ] as const) {
    test(`no horizontal scroll at ${w}x${h}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto('/dashboards/plant-energy/summary?ui=v2');
      await settle(page);
      const over = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      expect(over).toBe(false);
    });
  }

  test('bar geometry matches the mockup at 1920', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('/dashboards/plant-energy/summary?ui=v2');
    expect((await page.locator('#topbar').boundingBox())!.height).toBe(42);
    const lib = (await page.locator('#library').boundingBox())!;
    expect([lib.x, lib.y, lib.width]).toEqual([8, 50, 300]);
    expect(await page.locator('#topbar').evaluate((e) => getComputedStyle(e).backgroundColor)).toBe(
      'rgb(55, 125, 63)',
    );
  });

  test('legacy shell is untouched with ?ui=v1', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/dashboards?ui=v1');
    await expect(page.getByTestId('shell-v2')).toHaveCount(0);
    await expect(page.locator('main#main')).toBeVisible();
    await ctx.close();
  });
});

// DEV-019: tab text and the health pill were below 4.5:1; the full top bar (colour contrast included) must stay clean.
test.describe('redesign shell top bar accessibility', () => {
  for (const size of [
    { width: 1366, height: 768 },
    { width: 390, height: 844 },
  ]) {
    test(`top bar has no axe violations at ${size.width}px`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.goto('/dashboards/plant-energy/summary?ui=v2');
      await expect(page.locator('#topbar .tab').first()).toBeVisible();
      // Default rule set, including color-contrast and label-content-name-mismatch.
      const res = await new AxeBuilder({ page }).include('#topbar').analyze();
      expect(
        res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
      ).toEqual([]);
    });
  }
});
