import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from './support/test';
import { THEMES, THEME_KEY } from './support/routes';
import { settle, watchPage } from './support/watch';

// Screen deleted in Wave 4: stays on the legacy UI until then.
test.use({ ui: 'v1' });

const SHOTS = 'D:/Qtec-EMS-wt/qa-shots/detail';
mkdirSync(SHOTS, { recursive: true });

/** Every gadget type on Plant Summary (Device status is added by hand below). */
const GADGETS = [
  { slug: 'site-load', title: 'Site load', chart: 'canvas' },
  { slug: 'energy-today', title: 'Energy today', chart: 'canvas' },
  { slug: 'peak-demand', title: 'Peak demand vs MDI', chart: 'canvas' },
  { slug: 'power-factor', title: 'Power factor', chart: 'canvas' },
  { slug: 'fleet', title: 'Meters online', chart: 'canvas' },
  { slug: 'balance', title: 'Energy balance', chart: 'canvas' },
  { slug: 'load-profile', title: 'Load profile', chart: 'canvas' },
  { slug: 'weekly', title: 'Weekly compare', chart: 'canvas' },
  { slug: 'heatmap', title: 'Hour by day', chart: '.gd-heattable' },
  { slug: 'ranking', title: 'Feeder ranking', chart: 'canvas' },
  { slug: 'events', title: 'Recent events', chart: 'canvas' },
] as const;

const VIEWPORTS = [
  { name: '1440', width: 1440, height: 900 },
  { name: '390', width: 390, height: 844 },
] as const;

async function openDashboard(page: Page, theme: 'light' | 'dark') {
  const seen = watchPage(page);
  await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [THEME_KEY, theme]);
  await page.goto('/dashboards');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Plant Summary');
  await settle(page);
  return seen;
}

async function waitDetail(page: Page, chart: string) {
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[aria-busy="true"]')).toHaveCount(0, { timeout: 20_000 });
  await expect(
    dialog.getByRole('list', { name: 'Summary' }).or(dialog.getByLabel('Summary')).first(),
  ).toBeVisible();
  await expect(dialog.locator(chart).first()).toBeVisible({ timeout: 20_000 });
  // let the chart finish drawing (animation is off under reduced motion; wait for the frame anyway)
  await page.waitForTimeout(700);
  return dialog;
}

async function checkLayout(page: Page) {
  const body = page.locator('.gd-body');
  const over = await body.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(over, 'detail body scrolls horizontally').toBeLessThanOrEqual(1);
  const dlg = await page.getByRole('dialog').boundingBox();
  const vp = page.viewportSize()!;
  expect(dlg!.x + dlg!.width).toBeLessThanOrEqual(vp.width + 1);
  expect(dlg!.y + dlg!.height).toBeLessThanOrEqual(vp.height + 1);
}

for (const theme of THEMES) {
  for (const vp of VIEWPORTS) {
    test(`every gadget's maximize shows a real chart and numbers (${theme}, ${vp.name})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const seen = await openDashboard(page, theme);
      for (const g of GADGETS) {
        await page
          .getByRole('article', { name: g.title })
          .getByRole('button', { name: `Maximize ${g.title}` })
          .click();
        await expect(page).toHaveURL(new RegExp(`/dashboards/plant-summary/gadgets/${g.slug}$`));
        const dialog = await waitDetail(page, g.chart);
        await expect(dialog.locator('h2')).toContainText(g.title);
        await expect(
          dialog.getByRole('region', { name: /scrollable data table/ }).first(),
        ).toBeVisible();
        await expect(dialog.getByText('Asia/Karachi').first()).toBeVisible();
        await checkLayout(page);
        await page.screenshot({ path: `${SHOTS}/${g.slug}-${theme}-${vp.name}.png` });
        // Escape closes the overlay and the route goes back to the dashboard
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page).toHaveURL(/\/dashboards$/);
      }
      expect(seen.consoleEntries).toEqual([]);
    });
  }
}

test('Device status opens its detail from an unsaved dashboard', async ({ page }) => {
  const seen = watchPage(page);
  await page.goto('/dashboards');
  await settle(page);
  await page.getByRole('button', { name: 'New dashboard' }).click();
  await page.getByRole('button', { name: 'Add gadget' }).click();
  const add = page.getByRole('dialog', { name: 'Add gadget' });
  await add.getByLabel('Type').selectOption('device_status');
  await add.getByLabel('Title').fill('Meter status');
  await add.getByRole('button', { name: 'Apply' }).click();
  await page.getByRole('button', { name: 'Maximize Meter status' }).click();
  const dialog = await waitDetail(page, 'canvas');
  await expect(dialog.getByText(/Meters online/).first()).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Main Incomer' }).first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/device-status-light-1440.png` });
  expect(seen.consoleEntries).toEqual([]);
});

test('the detail is linkable; Back closes it; period and compare change the data; CSV downloads', async ({
  page,
}) => {
  const seen = watchPage(page);
  await page.goto('/dashboards/plant-summary/gadgets/site-load');
  const dialog = await waitDetail(page, 'canvas');
  await expect(dialog.getByRole('link', { name: /Open in Trends/ })).toHaveAttribute(
    'href',
    /\/trends\/energy\?.*preset=today/,
  );
  await dialog.getByLabel('Period').selectOption('last_7d');
  await expect(dialog.getByText(/^Last 7 d · /)).toBeVisible();
  await dialog.getByLabel('Compare').selectOption('previous');
  await expect(dialog.locator('.gd-range')).toContainText('vs the previous 7 d');
  await dialog.getByLabel('Period').selectOption('custom');
  await expect(dialog.getByLabel('From')).toBeVisible();
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Export CSV' }).click();
  expect((await download).suggestedFilename()).toMatch(/^site-load-.*\.csv$/);
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(seen.consoleEntries).toEqual([]);
});

test('Back closes the detail opened from the dashboard', async ({ page }) => {
  await openDashboard(page, 'light');
  await page.getByRole('button', { name: 'Maximize Power factor' }).click();
  await waitDetail(page, 'canvas');
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/\/dashboards$/);
});

test('Trends opens with the meters and period from the link', async ({ page }) => {
  await page.goto('/trends/energy?preset=7d&meters=mtr-10,mtr-11&metric=e_react_del');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Energy');
  await expect(page.getByRole('radio', { name: 'Last 7 days' })).toBeChecked();
});
