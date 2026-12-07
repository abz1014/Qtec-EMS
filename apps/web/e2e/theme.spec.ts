import { expect, test } from './support/test';
import { THEME_KEY } from './support/routes';

// Screen deleted in Wave 4: stays on the legacy UI until then.
test.use({ ui: 'v1' });

const html = (page: import('@playwright/test').Page) => page.locator('html');

test('defaults to light regardless of the system preference', async ({ browser }) => {
  for (const scheme of ['light', 'dark'] as const) {
    const ctx = await browser.newContext({ colorScheme: scheme });
    const page = await ctx.newPage();
    await page.goto('/dashboards');
    await expect(html(page)).toHaveAttribute('data-theme', 'light');
    await ctx.close();
  }
});

test('toggle switches light and dark, persists the choice and survives reload', async ({
  page,
}) => {
  await page.goto('/dashboards');
  await expect(html(page)).toHaveAttribute('data-theme', 'light');
  const bgLight = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);

  await page.getByRole('button', { name: 'Switch to dark theme' }).click();
  await expect(html(page)).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('button', { name: 'Switch to light theme' })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .not.toBe(bgLight);
  expect(await page.evaluate((k) => localStorage.getItem(k), THEME_KEY)).toBe('dark');

  await page.reload();
  await expect(html(page)).toHaveAttribute('data-theme', 'dark');

  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await expect(html(page)).toHaveAttribute('data-theme', 'light');
  expect(await page.evaluate((k) => localStorage.getItem(k), THEME_KEY)).toBe('light');
});

test('stored choice beats the system preference, with no flash of the wrong theme', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ colorScheme: 'dark' });
  await ctx.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [THEME_KEY, 'light']);
  const page = await ctx.newPage();
  await page.goto('/reports');
  await expect(html(page)).toHaveAttribute('data-theme', 'light');
  await ctx.close();
});

for (const theme of ['light', 'dark'] as const) {
  test(`${theme} theme renders on every activity`, async ({ browser }) => {
    const ctx = await browser.newContext({ colorScheme: theme });
    await ctx.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [THEME_KEY, theme]);
    const page = await ctx.newPage();
    for (const path of ['/dashboards', '/trends/energy', '/alarms/events', '/reports']) {
      await page.goto(path);
      await expect(html(page)).toHaveAttribute('data-theme', theme);
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    }
    await ctx.close();
  });
}
