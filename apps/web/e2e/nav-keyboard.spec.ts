import { expect, test, type Page } from './support/test';
import { V2_NAV_LABELS } from './support/routes';
import { freezeMockupClock } from './support/clock';

test.use({ ui: 'v2' });

test.beforeEach(async ({ page }) => {
  await freezeMockupClock(page);
});

const focusedName = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el ? (el.getAttribute('aria-label') ?? el.textContent?.trim() ?? el.tagName) : null;
  });

/**
 * Open a route and wait until the v2 shell (top bar tabs) has rendered. The shell mounts only once /auth/me has
 * answered; pressing Tab earlier walks the pre-shell DOM and the focus is lost when the shell replaces it.
 */
async function gotoShell(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByTestId('shell-v2')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeAttached();
}

async function tabUntil(page: Page, label: string, max = 30) {
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    if ((await focusedName(page)) === label) return;
  }
  throw new Error(`"${label}" not reached by Tab within ${max} presses`);
}

test('skip link is first in tab order and moves focus to the content', async ({ page }) => {
  await gotoShell(page, '/dashboards/plant-energy/summary');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('#content')).toBeFocused();
});

test('every top tab is reachable and activatable by keyboard alone', async ({ page }) => {
  await gotoShell(page, '/dashboards/plant-energy/summary');
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  const expected: Record<string, RegExp> = {
    "WHAT'S NEW": /\/whats-new$/,
    DIAGRAMS: /\/diagrams\/one-line$/,
    TRENDS: /\/trends\/[^/]+$/,
    ALARMS: /\/alarms\/active$/,
    REPORTS: /\/reports\/energy-usage$/,
    'SAVED REPORTS': /\/saved-reports$/,
    DASHBOARDS: /\/dashboards\/[^/]+\/[^/]+$/,
  };
  for (const label of V2_NAV_LABELS.filter((l) => l !== 'DASHBOARDS')) {
    // Start each hop from the page top so the path is the real tab order.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await tabUntil(page, label);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(expected[label]!);
  }
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await tabUntil(page, 'DASHBOARDS');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(expected.DASHBOARDS!);
});

test('focused top tab shows a visible focus indicator', async ({ page }) => {
  await gotoShell(page, '/dashboards/plant-energy/summary');
  await tabUntil(page, 'DASHBOARDS');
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

test('Setup (the gear in the top bar, not a tab) is reachable and activatable by keyboard', async ({
  page,
}) => {
  await gotoShell(page, '/dashboards/plant-energy/summary');
  await tabUntil(page, 'Setup', 40);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/setup$/);
});
