import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { freezeMockupClock } from './support/clock';
import { settle } from './support/watch';

const Q = 'fixture=mockup&ui=v2';

test.describe('G2 meter list and device page', () => {
  test.beforeEach(async ({ page }) => {
    await freezeMockupClock(page);
  });

  test('list opens a device, every tab renders, THD is Not measured', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`/diagrams/meter-list?${Q}`);
    await settle(page);
    await expect(page.getByRole('heading', { name: 'Meter List', level: 1 })).toBeAttached();
    await expect(page.getByText(/\d+ active meters/)).toBeVisible();
    await page.getByRole('link', { name: /Press Line 1/ }).click();
    await expect(page).toHaveURL(/\/diagrams\/device\/m02/);
    await expect(page.getByRole('tab', { name: 'Volts / Amps' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByText('Voltage L-L (avg)')).toBeVisible();
    await expect(page.getByText('Set rated current to see % load.')).toBeVisible();

    await page.getByRole('tab', { name: 'Power Quality' }).click();
    await expect(page).toHaveURL(/tab=pq/);
    await expect(page.getByTestId('thd-not-measured')).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

    await page.getByRole('tab', { name: 'Energy & Demand' }).click();
    await expect(page.getByText('Peak demand this month')).toBeVisible();
    await expect(page.getByText('Net active energy, meter total (import - export)')).toBeVisible();
    await page.getByRole('tab', { name: 'Logs' }).click();
    await page.getByRole('tab', { name: 'Setup' }).click();
    await expect(page.getByText('Not set').first()).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    expect(overflow).toBe(false);
  });

  test('unknown meter shows the not-found card; axe clean at 390', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`/diagrams/device/nope?${Q}`);
    await settle(page);
    await expect(page.getByText('Meter not found')).toBeVisible();
    await page.goto(`/diagrams/meter-list?${Q}`);
    await settle(page);
    await expect(page.getByText(/active meters/)).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.goto(`/diagrams/device/m02?${Q}`);
    await settle(page);
    await expect(page.getByRole('tab', { name: 'Setup' })).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
});
