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
    // the rows are the children: their kWh add up to the total the gadget states
    const head = (await page.locator('.pl-total').first().textContent()) ?? '';
    const shown = Number((/Total: ([\d,]+) kWh/.exec(head)?.[1] ?? 'NaN').replaceAll(',', ''));
    const kwh = text
      .trim()
      .split('\n')
      .slice(1)
      .map((l) => Number(l.split(',')[2]));
    expect(Math.abs(kwh.reduce((x, y) => x + y, 0) - shown)).toBeLessThanOrEqual(1);
  });

  test('sankey: the legs plus the unmetered leg are the incomer', async ({ page }) => {
    await page.goto(`${PAGES[2][1]}${BASE}`);
    const note = (await page.locator('.pl-note').textContent()) ?? '';
    const n = (re: RegExp) => Number((re.exec(note)?.[1] ?? 'NaN').replaceAll(',', ''));
    const inc = n(/Incomer ([\d,]+) kWh/);
    expect(inc).toBeGreaterThan(0);
    expect(Math.abs(n(/areas ([\d,]+) kWh/) + n(/losses ([\d,]+) kWh/) - inc)).toBeLessThanOrEqual(
      1,
    );
  });

  for (const [name, path, body, csv, nth] of [
    ['ranking', PAGES[0][1], '.pl-rank', 'area-energy-ranking.csv', 0],
    ['ranking by day', PAGES[0][1], '.pl-rank', 'meter-energy-ranking-by-day.csv', 1],
    ['heat map', PAGES[1][1], '.pl-hm', 'site-energy-heatmap.csv', 0],
    ['sankey', PAGES[2][1], '.pl-sk', 'plant-energy-sankey.csv', 0],
    ['status', PAGES[3][1], '.pl-st', 'meter-status.csv', 0],
  ] as const) {
    test(`${name}: Maximize, Export CSV and Open in Trends work`, async ({ page }) => {
      await page.goto(`${path}${BASE}`);
      const card = page.locator('.gadget', { has: page.locator(body) }).nth(nth);
      await expect(card.locator(body)).toBeVisible();
      await card.getByRole('button', { name: 'Maximize' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await card.getByRole('button', { name: 'Gadget menu' }).click();
      const [dl] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('menuitem', { name: 'Export CSV' }).click(),
      ]);
      expect(dl.suggestedFilename()).toBe(csv);
      await card.getByRole('button', { name: 'Gadget menu' }).click();
      await page.getByRole('menuitem', { name: 'Open in Trends' }).click();
      await expect(page).toHaveURL(/\/trends\//);
    });
  }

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
