import { expect, test, type Page } from '@playwright/test';
import { NAV_LABELS } from './support/routes';

const focusedName = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el ? (el.getAttribute('aria-label') ?? el.textContent?.trim() ?? el.tagName) : null;
  });

/**
 * Open a route and wait until the shell (header nav, theme toggle) has rendered. The shell mounts only
 * once /auth/me has answered; pressing Tab earlier walks the pre-shell DOM and the focus is lost when the
 * shell replaces it, which under CPU load made tabUntil run out of presses.
 */
async function gotoShell(page: Page, path: string) {
  await page.goto(path);
  await expect(page.locator('main#main')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeAttached();
}

async function tabUntil(page: Page, label: string, max = 30) {
  // the shell renders once /auth/me answers; Tab before that walks a different page
  await expect(page.locator('main#main')).toBeVisible();
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    if ((await focusedName(page)) === label) return;
  }
  throw new Error(`"${label}" not reached by Tab within ${max} presses`);
}

test('skip link is first in tab order and moves focus to main', async ({ page }) => {
  await page.goto('/dashboards');
  await expect(page.locator('main#main')).toBeVisible(); // the shell renders once /auth/me answers
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('main#main')).toBeFocused();
});

test('every activity is reachable and activatable by keyboard alone', async ({ page }) => {
  await gotoShell(page, '/dashboards');
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  const expected: Record<string, string> = {
    Diagrams: '/diagrams',
    Trends: '/trends/energy',
    Alarms: '/alarms/active',
    Reports: '/reports',
    'Saved Reports': '/saved-reports',
    Setup: '/setup/hierarchy',
    Dashboards: '/dashboards',
  };
  for (const label of [...NAV_LABELS.slice(1), NAV_LABELS[0]]) {
    // Start each hop from the page top so the path is the real tab order.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await tabUntil(page, label);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`${expected[label]}$`));
  }
});

test('focused controls show a visible focus indicator', async ({ page }) => {
  await gotoShell(page, '/dashboards');
  await tabUntil(page, 'Dashboards');
  const style = await page.evaluate(() => {
    const cs = getComputedStyle(document.activeElement as Element);
    return {
      outlineStyle: cs.outlineStyle,
      outlineWidth: parseFloat(cs.outlineWidth),
      shadow: cs.boxShadow,
    };
  });
  expect(
    (style.outlineStyle !== 'none' && style.outlineWidth >= 2) || style.shadow !== 'none',
  ).toBe(true);
});

test('theme toggle is keyboard operable', async ({ page }) => {
  await gotoShell(page, '/dashboards');
  await tabUntil(page, 'Switch to dark theme');
  await page.keyboard.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});
