import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './support/test';

// The create buttons of the library panel (DEV-046): "+" and the options menu on Dashboards, Trends and Alarms;
// no button where there is nothing to create; no Import. "New folder" (Dashboards) is in v2-library-folders.
test.use({ ui: 'v2' });

const STORE = 'qtech.mock.library';
const SUMMARY = '/dashboards/plant-energy/summary';

const stored = (page: Page) =>
  page.evaluate(
    (k) =>
      JSON.parse(localStorage.getItem(k) ?? '[]') as Array<{
        kind: string;
        scope: string;
        name: string;
        doc: { gadgets?: unknown[]; q?: string; priority?: string[] };
      }>,
    STORE,
  );
const lib = (page: Page) => page.locator('#library');
const plus = (page: Page, name: string) =>
  lib(page).locator('.lib-foot-btns').getByRole('button', { name });
const window_ = (page: Page, name: string) => page.getByRole('dialog', { name });
const noGadgets = (page: Page) => page.getByRole('heading', { name: 'No gadgets yet' });

/** Opens the New dashboard window from the footer with the keyboard. */
async function openNew(page: Page) {
  await expect(plus(page, 'New dashboard')).toBeEnabled();
  await plus(page, 'New dashboard').focus();
  await page.keyboard.press('Enter');
  const dialog = window_(page, 'New dashboard');
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toBeFocused();
  return dialog;
}

test.describe('new dashboard', () => {
  test('create by keyboard, add a gadget, Save, reload: the gadget is still there', async ({
    page,
  }) => {
    await page.goto(SUMMARY);
    const dialog = await openNew(page);
    await page.keyboard.type('Night shift');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/dashboards\/my\/[^/?]+\?edit=1$/);
    await expect(dialog).toBeHidden();
    await expect(noGadgets(page)).toHaveCount(1);
    await page.getByRole('button', { name: 'Add gadget' }).click();
    await window_(page, 'Add gadget').getByRole('button', { name: 'Apply' }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).not.toHaveURL(/edit=1/);
    await expect(page.locator('.gadget')).toHaveCount(1);
    await page.reload();
    await expect(page.locator('.gadget')).toHaveCount(1);
    await expect(lib(page).getByRole('link', { name: /Night shift/ })).toBeVisible();
  });

  test('an empty dashboard says so and "Add gadgets" opens edit mode', async ({ page }) => {
    await page.goto(SUMMARY);
    await openNew(page);
    await page.keyboard.type('Empty');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Cancel editing' }).click();
    await expect(noGadgets(page)).toHaveCount(1);
    const url = page.url();
    await page.goto(`${url}?kiosk=1`);
    await expect(noGadgets(page)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add gadgets' })).toHaveCount(0);
    await page.goto(url);
    await page.getByRole('button', { name: 'Add gadgets' }).click();
    await expect(page).toHaveURL(/edit=1/);
    await expect(noGadgets(page)).toHaveCount(1);
  });

  test('a double click on Create makes one dashboard', async ({ page }) => {
    await page.goto(SUMMARY);
    const dialog = await openNew(page);
    await page.keyboard.type('Once');
    await dialog.getByRole('button', { name: 'Create' }).dblclick();
    await expect(page).toHaveURL(/\/dashboards\/my\/[^/?]+\?edit=1$/);
    expect((await stored(page)).filter((i) => i.name === 'Once')).toHaveLength(1);
  });

  test('a double click on "+" leaves the window open', async ({ page }) => {
    await page.goto(SUMMARY);
    // the window's code is loaded on first use: load it, so the second press meets the background
    await openNew(page);
    await page.keyboard.press('Escape');
    await plus(page, 'New dashboard').dblclick();
    await expect(window_(page, 'New dashboard')).toBeVisible();
  });

  test('a 200-letter name without spaces gives no sideways scroll at 1440 px', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(SUMMARY);
    const dialog = await openNew(page);
    await dialog.getByRole('textbox', { name: 'Name' }).fill('a'.repeat(200));
    await dialog.getByRole('button', { name: 'Create' }).click();
    await page.getByRole('button', { name: 'Cancel editing' }).click();
    await expect(page.locator('.pl-private')).toBeVisible();
    expect(
      await page.evaluate(() =>
        [document.documentElement, document.querySelector('.pl-private')!].map(
          (e) => e.scrollWidth - e.clientWidth,
        ),
      ),
    ).toEqual([0, 0]);
  });

  test('Escape closes the window; focus returns to the opener, also the menu', async ({ page }) => {
    await page.goto(SUMMARY);
    await openNew(page);
    await page.keyboard.press('Escape');
    await expect(plus(page, 'New dashboard')).toBeFocused();
    const menu = page.getByRole('button', { name: 'Library options' });
    await menu.focus();
    await page.keyboard.press('Enter');
    // focus moves into the menu on the first entry
    await expect(page.getByRole('menuitem', { name: 'New dashboard' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(window_(page, 'New dashboard').getByRole('textbox')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
  });

  test('operator: "Everyone on this site" is off', async ({ page }) => {
    await page.goto(`${SUMMARY}?mockRole=operator`);
    const dialog = await openNew(page);
    await expect(dialog.getByRole('radio', { name: 'Only me' })).toBeChecked();
    await expect(
      dialog.getByRole('radio', { name: 'Everyone on this site (engineers and admins only)' }),
    ).toBeDisabled();
  });

  test('viewer: "+" and the menu entry are off with the reason', async ({ page }) => {
    await page.goto(`${SUMMARY}?mockRole=viewer`);
    const why = 'Your role cannot change library items.';
    await expect(plus(page, 'New dashboard')).toHaveAttribute('title', why);
    await expect(plus(page, 'New dashboard')).toBeDisabled();
    await page.getByRole('button', { name: 'Library options' }).click();
    await expect(page.getByRole('menuitem', { name: 'New dashboard' })).toBeDisabled();
  });

  test('the window has no axe violations', async ({ page }) => {
    await page.goto(SUMMARY);
    await openNew(page);
    const res = await new AxeBuilder({ page }).include('.q-dialog').analyze();
    expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  });

  test('at 390 px the window fits and nothing scrolls sideways', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(SUMMARY);
    // a phone starts with the panel collapsed
    await page.getByRole('button', { name: 'Expand library panel' }).click();
    await openNew(page);
    const box = (await window_(page, 'New dashboard').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(
      await page.evaluate(() => {
        const d = document.querySelector('.q-dialog')!;
        return [
          d.scrollWidth - d.clientWidth,
          document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ];
      }),
    ).toEqual([0, 0]);
  });
});

test.describe('new alarm view and new trend', () => {
  test('a filter that is set is kept in the saved view', async ({ page }) => {
    await page.goto('/alarms/active');
    await page.getByRole('searchbox', { name: /Search alarms/i }).fill('demand');
    await plus(page, 'New view').click();
    const dialog = window_(page, 'Save view');
    await expect(dialog.getByRole('textbox', { name: 'View name' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(plus(page, 'New view')).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.type('Demand only');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/alarms\/views\//);
    expect((await stored(page)).find((i) => i.name === 'Demand only')?.doc.q).toBe('demand');
  });

  test('from By Priority it opens on Active; reload and Back do not open it again', async ({
    page,
  }) => {
    await page.goto('/alarms/priority');
    await plus(page, 'New view').click();
    await expect(window_(page, 'Save view')).toBeVisible();
    await expect(page).toHaveURL(/\/alarms\/active$/);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Save view' })).toBeVisible();
    await expect(window_(page, 'Save view')).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/alarms\/priority$/);
    await page.goForward();
    await expect(page.getByRole('button', { name: 'Save view' })).toBeVisible();
    await expect(window_(page, 'Save view')).toHaveCount(0);
  });

  test('viewer: "New view" is off with the reason', async ({ page }) => {
    await page.goto('/alarms/active?mockRole=viewer');
    await expect(plus(page, 'New view')).toHaveAttribute('title', 'Your role cannot save views');
    await expect(plus(page, 'New view')).toBeDisabled();
  });

  test('"New trend" opens the new trend page', async ({ page }) => {
    await page.goto('/trends/site-load?mockRole=viewer');
    await plus(page, 'New trend').click();
    await expect(page).toHaveURL(/\/trends\/new$/);
  });

  test('panels with nothing to create have only Home', async ({ page }) => {
    for (const path of ['/diagrams/one-line', '/reports/energy-usage', '/whats-new']) {
      await page.goto(path);
      await expect(lib(page).locator('.lib-foot-btns button')).toHaveCount(1);
      await expect(plus(page, 'Home')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Library options' })).toHaveCount(0);
    }
  });
});
