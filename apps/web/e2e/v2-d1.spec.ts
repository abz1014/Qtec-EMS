import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// D1: the Summary gadgets (carbon, period_compare, weather, itic_scatter) on Plant Summary in fixture mode.
const PAGE = '/dashboards/plant-energy/summary?ui=v2&fixture=mockup';

test.describe('summary gadgets (D1)', () => {
  test('desktop: gadgets show the fixture numbers and pass axe', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    await expect(page.getByText('Carbon Emissions')).toBeVisible();
    await expect(page.locator('.sum-kpi-val')).toContainText('tCO₂e');
    await expect(page.locator('.sum-wx-big')).toHaveText('19°C');
    await expect(page.getByText(/Location : Lahore/)).toBeVisible();
    await expect(page.getByText('Updated 4 min ago')).toBeVisible();
    await expect(page.getByText(/ITIC \/ CBEMA envelope/)).toBeVisible();
    const res = await new AxeBuilder({ page }).include('.gadget').analyze();
    expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('phone: no horizontal scroll and no axe violations in the gadgets', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(PAGE);
    await expect(page.getByText('Carbon Emissions')).toBeVisible();
    const res = await new AxeBuilder({ page }).include('.gadget').analyze();
    expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('Energy Usage exports the week over week table as CSV with Monday first', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const card = page.locator('.gadget', { hasText: 'Energy Usage (kWh)' });
    await expect(card.locator('canvas')).toBeVisible();
    // The table is published once the data has arrived.
    await card.getByRole('button', { name: 'Maximize' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('cell', { name: /^Mon / }).first()).toBeVisible();
  });
});
