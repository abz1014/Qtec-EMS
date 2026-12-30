import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// The data-driven library panel of the redesign shell (?ui=v2): menus, keyboard and accessibility.
test.describe('library panel v2', () => {
  test('row menu opens by keyboard, shows reasons for read-only items, and Escape closes it', async ({
    page,
  }) => {
    await page.goto('/dashboards/plant-energy/summary?ui=v2');
    const kebab = page.getByRole('button', { name: 'More actions for Plant Summary' });
    await kebab.focus();
    await page.keyboard.press('ArrowDown');
    const menu = page.getByRole('menu', { name: 'More actions for Plant Summary' });
    await expect(menu).toBeVisible();
    const rename = menu.getByRole('menuitem', { name: 'Rename' });
    await expect(rename).toBeDisabled();
    await expect(rename).toHaveAttribute('title', /read-only/);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(kebab).toBeFocused();
  });

  test('header options menu and Back row work', async ({ page }) => {
    await page.goto('/dashboards/plant-energy/summary?ui=v2');
    await page.getByRole('button', { name: 'Library options' }).click();
    const entries = page.getByRole('menu', { name: 'Library options' }).getByRole('menuitem');
    await expect(entries).toHaveText(['New dashboard', 'New folder']);
    await expect(entries.first()).toBeEnabled();
    await expect(entries.last()).toBeEnabled();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Back/ }).click();
    await expect(page.getByText('2 - Operations')).toBeVisible();
  });

  test('panel has no axe violations', async ({ page }) => {
    await page.goto('/dashboards/plant-energy/summary?ui=v2');
    await expect(page.locator('#library .lib-row').first()).toBeVisible();
    const res = await new AxeBuilder({ page }).include('#library').analyze();
    expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  });
});
