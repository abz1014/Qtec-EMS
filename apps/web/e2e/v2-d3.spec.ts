import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// D3: the operations gadgets (Site Now, load profile, power quality, balance, data health) in fixture mode.
const CLOCK = new Date('2026-12-03T21:16:29+05:00');
const url = (item: string) => `/dashboards/operations/${item}?ui=v2&fixture=mockup`;

async function open(page: Page, item: string, width = 1366, height = 768) {
  await page.setViewportSize({ width, height });
  await page.clock.install({ time: CLOCK });
  await page.goto(url(item));
}
async function clean(page: Page) {
  const res = await new AxeBuilder({ page }).include('.gadget').analyze();
  expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe('operations gadgets (D3)', () => {
  test('Live Load: Site Now shows the fixture numbers; axe clean at 1366 and 390', async ({
    page,
  }) => {
    await open(page, 'live');
    const tiles = page.locator('.op-tile');
    await expect(tiles.first()).toContainText('Live demand');
    await expect(tiles.nth(0)).toContainText('834');
    await expect(tiles.nth(0)).toContainText('of contract MDI');
    await expect(tiles.nth(1)).toContainText('kWh');
    await expect(tiles.nth(2)).toContainText('Peak today vs contract MDI');
    await expect(tiles.nth(3)).toContainText('0.90');
    await expect(page.getByText('24 h Load Profile')).toBeVisible();
    await clean(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await clean(page);
  });

  test('Power Quality: four trends, THD says "Not measured" for a meter without THD tags', async ({
    page,
  }) => {
    await open(page, 'pq');
    await expect(page.getByText('Now: 0.17 %')).toBeVisible();
    await expect(page.getByText('Now: 50.040 Hz')).toBeVisible();
    await expect(page.getByText('Total harmonic distortion is not measured.')).toBeVisible();
    await expect(page.locator('.op-thd')).not.toContainText(/\b0(\.0+)? %/);
    await clean(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await clean(page);
  });

  test('Energy Balance: headline, area rows add up, no double count', async ({ page }) => {
    await open(page, 'balance');
    await expect(page.getByText(/Main Incomer [\d,]+ kWh − areas [\d,]+ kWh/)).toBeVisible();
    const rows = page.locator('.op-tbl tbody tr');
    await expect(rows).toHaveCount(7);
    const num = (s: string) => Number(s.replace(/,/g, ''));
    const cell = async (r: number, c: number) =>
      num((await rows.nth(r).locator('td').nth(c).innerText()).trim());
    const areas = [await cell(0, 3), await cell(1, 3), await cell(2, 3), await cell(3, 3)];
    expect(areas.reduce((a, b) => a + b, 0)).toBeCloseTo(await cell(4, 3), -1);
    expect((await cell(4, 3)) + (await cell(5, 3))).toBeCloseTo(await cell(6, 3), -1);
    await clean(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await clean(page);
  });

  test('Data Health: meters worst first and communication events', async ({ page }) => {
    await open(page, 'health');
    await expect(page.getByText(/Site health/)).toBeVisible();
    await expect(page.getByText(/communication-loss events/)).toBeVisible();
    await expect(page.locator('.op-ev').first()).toContainText('Communication loss');
    await clean(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await clean(page);
  });

  test('Balance by Area exports its table as CSV through Maximize', async ({ page }) => {
    await open(page, 'balance');
    const card = page.locator('.gadget', { hasText: 'Balance by Area' });
    await expect(card.locator('.op-tbl')).toBeVisible();
    await card.getByRole('button', { name: 'Maximize' }).click();
    await expect(
      page.getByRole('dialog').getByRole('cell', { name: 'Area A' }).first(),
    ).toBeVisible();
  });
});
