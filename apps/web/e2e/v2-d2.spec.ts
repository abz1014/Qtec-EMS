import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// D2: the plant gadgets (ranking, ranking by day, heat maps, sankey, status table) on the redesign shell, in
// fixture mode (the mockup's demo plant).
const BASE = '?ui=v2&fixture=mockup';
// The fixture plant's data ends at this instant (as in the reference shots).
const CLOCK = new Date('2026-12-03T21:16:29+05:00');
const PAGES = [
  ['ranking', '/dashboards/plant-energy/ranking', '.pl-rank'],
  ['heatmaps', '/dashboards/plant-energy/heatmaps', '.pl-hm, .pl-mult'],
  ['sankey', '/dashboards/plant-energy/sankey', '.pl-sk'],
  ['status', '/dashboards/plant-energy/status', '.pl-st'],
] as const;

test.describe('v2 plant gadgets', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.install({ time: CLOCK });
  });

  for (const [name, path, body] of PAGES) {
    for (const [w, h] of [
      [1366, 768],
      [390, 844],
    ] as const) {
      test(`${name}: no axe violations and no sideways scroll at ${w}px`, async ({ page }) => {
        await page.setViewportSize({ width: w, height: h });
        await page.goto(`${path}${BASE}`);
        await expect(page.locator(body).first()).toBeVisible();
        const res = await new AxeBuilder({ page }).include('.gadget').analyze();
        expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
      });
    }
  }

  test('ranking: the areas plus the unmetered energy add up to the incomer', async ({ page }) => {
    await page.goto(`${PAGES[0][1]}${BASE}`);
    const text = (await page.locator('.pl-total').first().textContent()) ?? '';
    const n = (re: RegExp) => Number((re.exec(text)?.[1] ?? 'NaN').replaceAll(',', ''));
    const total = n(/Total: ([\d,]+) kWh/);
    const incomer = n(/Main Incomer ([\d,]+) kWh/);
    const loss = n(/losses ([\d,]+) kWh/);
    expect(total).toBeGreaterThan(0);
    // rounded to whole kWh in the text: allow 1 kWh
    expect(Math.abs(total + loss - incomer)).toBeLessThanOrEqual(1);
    await expect(page.locator('.pl-total').nth(1)).toContainText('10 meters, 7 days');
  });

  test('Export CSV of the ranking downloads the table the gadget shows', async ({ page }) => {
    await page.goto(`${PAGES[0][1]}${BASE}`);
    await expect(page.locator('.pl-total').first()).toBeVisible();
    await page.getByRole('button', { name: 'Gadget menu' }).first().click();
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('menuitem', { name: 'Export CSV' }).click(),
    ]);
    expect(dl.suggestedFilename()).toBe('area-energy-ranking.csv');
    const text = await (await import('node:fs/promises')).readFile((await dl.path())!, 'utf8');
    expect(text.split('\n')[0]).toContain('Rank (ascending)');
    expect(text.split('\n').length).toBeGreaterThan(2);
  });

  test('status table: sorts by a column and opens the meter page', async ({ page }) => {
    await page.goto(`${PAGES[3][1]}${BASE}`);
    const rows = page.locator('.pl-tbl tbody tr');
    await expect(rows).toHaveCount(11);
    await page.getByRole('button', { name: 'Sort by kW', exact: true }).click();
    await expect(page.locator('th[aria-sort="ascending"]')).toContainText('kW');
    // offline meter: dashes instead of values, and it does not count as online
    const off = page.locator('tr.pl-row.offline');
    await expect(off).toHaveCount(1);
    await expect(page.locator('.pl-st-sum')).toContainText('1 offline');
    await page.locator('.pl-tbl tbody tr a').first().click();
    await expect(page).toHaveURL(/\/diagrams\/device\//);
  });
});
