import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// D4: the energy and cost gadgets on the three Energy dashboards of the redesign (?ui=v2).
const PAGES = {
  // Fixture mode: the simulated API takes about a minute for 24 monthly stats calls (mock owner follow-up).
  annual: '/dashboards/plant-energy/annual?ui=v2&fixture=mockup',
  last30: '/dashboards/plant-energy/last30?ui=v2',
  cost: '/dashboards/plant-energy/cost?ui=v2',
};

test.describe('energy and cost gadgets', () => {
  test('cost gadgets without a tariff show the Setup hint and no amounts as real', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGES.cost);
    const notes = page.getByTestId('tariff-not-set');
    await expect(notes).toHaveCount(4);
    await expect(notes.first()).toContainText('Set tariff rates in Setup');
    await expect(notes.first()).toContainText('sample values');
    // the card header carries the Preview badge (the document sets it), never a second one in the body
    await expect(page.getByText('Preview — needs tariff setup')).toHaveCount(4);
    await expect(page.locator('.g-body canvas')).toHaveCount(4);
  });

  test('cost gadgets with a tariff (fixture) show real amounts and no Setup hint', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`${PAGES.cost}&fixture=mockup&fixtureTariff=1`);
    await expect(page.locator('.g-body canvas')).toHaveCount(4);
    await expect(page.getByTestId('tariff-not-set')).toHaveCount(0);
  });

  // TODO(X2.0 follow-up): the cost documents carry a fixed "Preview" badge in the JSON, so it stays after a
  // tariff is set. Remove `.skip` when the follow-up that drops it (or hides it when configured) lands.
  test.skip('the card badge is gone once the tariff is set', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`${PAGES.cost}&fixture=mockup&fixtureTariff=1`);
    await expect(page.locator('.g-body canvas')).toHaveCount(4);
    await expect(page.getByText('Preview — needs tariff setup')).toHaveCount(0);
  });

  for (const [name, url] of Object.entries(PAGES)) {
    for (const [w, h] of [
      [1366, 768],
      [390, 844],
    ] as const) {
      test(`${name} has no axe violations and no horizontal scroll at ${w}px`, async ({ page }) => {
        await page.setViewportSize({ width: w, height: h });
        await page.goto(url);
        await expect(page.locator('.g-body canvas').first()).toBeVisible();
        const res = await new AxeBuilder({ page }).include('.ems-grid').analyze();
        expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth,
        );
        expect(overflow, 'horizontal scroll').toBe(false);
      });
    }
  }
});
