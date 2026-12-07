import AxeBuilder from '@axe-core/playwright';
import { promises as fs } from 'node:fs';
import { expect, test } from '@playwright/test';

// D1: the Summary gadgets (carbon, period_compare, weather, itic_scatter) on Plant Summary in fixture mode.
const PAGE = '/dashboards/plant-energy/summary?ui=v2&fixture=mockup';

// The fixture data ends on Thu 03 Dec 2026: freeze the page clock there (as the fidelity runs do) so the week
// shown has readings whatever day the suite runs (on a Monday, or after the demo week, it has none).
const FIXTURE_NOW = new Date('2026-12-03T21:16:29+05:00');

test.describe('summary gadgets (D1)', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.install({ time: FIXTURE_NOW });
  });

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

  test('Energy Usage: Export CSV downloads the week over week table, Monday first', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const card = page.locator('.gadget', { hasText: 'Energy Usage (kWh)' });
    await expect(card.locator('canvas')).toBeVisible();
    // Open the maximize table first: it shows once the body has published its data.
    await card.getByRole('button', { name: 'Maximize' }).click();
    await expect(
      page.getByRole('dialog').getByRole('cell', { name: /^Mon / }).first(),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await card.getByRole('button', { name: 'Gadget menu' }).click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('menuitem', { name: 'Export CSV' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('energy-usage.csv');
    const raw = await fs.readFile((await download.path())!, 'utf8');
    const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    const lines = text.trim().split(/\r?\n/);
    expect(lines[0]).toBe('Period,Last week (kWh),This week (kWh)');
    expect(lines).toHaveLength(8);
    expect(lines[1]).toMatch(/^Mon /);
    expect(lines[7]).toMatch(/^Sun /);
  });
});
