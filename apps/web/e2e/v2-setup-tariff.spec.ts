import AxeBuilder from '@axe-core/playwright';
import { freezeMockupClock } from './support/clock';
import { expect, test, type Page } from './support/test';

// K2: Setup > Tariff and Setup > Weather location (redesign shell, mock API).
const TARIFF = '/setup/tariff?ui=v2';
const WEATHER = '/setup/weather?ui=v2';
const SIZES = [
  [1366, 768],
  [390, 844],
] as const;

async function noOverflow(page: Page) {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over).toBeLessThanOrEqual(0);
}

test.describe('K2 tariff', () => {
  test.beforeEach(async ({ page }) => {
    await freezeMockupClock(page);
  });

  /** Only an administrator changes rates. */
  const ADMIN = `${TARIFF}&mockRole=admin`;

  test('admin sets the first TOU rates, confirms the months and sees last month cost', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(ADMIN);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tariff');
    await expect(page.locator('.k2-state')).toHaveText('Not set');
    await expect(page.getByText(/to see last month/)).toBeVisible();

    await page.getByLabel('Off-peak rate (PKR per kWh)').fill('32');
    await page.getByLabel('Peak rate (PKR per kWh)', { exact: true }).fill('41');
    await page.getByRole('button', { name: 'Add peak window' }).click();
    await page.getByLabel('Window 1 start').selectOption('18');
    await page.getByLabel('Window 1 end').selectOption('22');
    await expect(page.getByTestId('coverage')).toContainText('Peak 18:00 to 22:00 (4 h)');
    await page.getByRole('button', { name: 'Save rates' }).click();

    const review = page.getByTestId('change-review');
    await expect(review).toContainText('Reports already saved do not change');
    await expect(page.getByRole('table', { name: 'Months that change' })).toContainText('so far');
    await page.getByRole('button', { name: 'Confirm and save' }).click();

    await expect(page.getByText('Tariff saved.')).toBeVisible();
    await expect(page.locator('.k2-state')).toHaveText('Configured');
    await expect(page.getByTestId('cost-preview')).toContainText('Cost for last month');
    await expect(page.getByTestId('cost-preview')).toContainText('PKR');
  });

  test('admin adds new rates from a date and deletes them, seeing the months both times', async ({
    page,
  }) => {
    await page.goto(ADMIN);
    await page.getByLabel('Off-peak rate (PKR per kWh)').fill('32');
    await page.getByRole('button', { name: 'Save rates' }).click();
    await page.getByRole('button', { name: 'Confirm and save' }).click();
    await page.getByRole('button', { name: 'Add new rates from a date' }).click();
    await page.getByLabel('Off-peak rate (PKR per kWh)').fill('40');
    await page.getByLabel('Rates apply from (site date)').fill('2026-01-01');
    await page.getByRole('button', { name: 'Add rates' }).click();
    await expect(page.getByTestId('change-review')).toContainText('+');
    await page.getByRole('button', { name: 'Confirm and save' }).click();
    await expect(page.getByText('Rates added.')).toBeVisible();

    await page.getByRole('button', { name: 'Delete version 2' }).click();
    await expect(page.getByTestId('change-review')).toBeVisible();
    await page.getByRole('button', { name: 'Confirm delete version 2' }).click();
    await expect(page.getByText('Version deleted.')).toBeVisible();
  });

  for (const [w, h] of SIZES) {
    test(`the months that change are axe clean at ${w}px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(ADMIN);
      await page.getByLabel('Off-peak rate (PKR per kWh)').fill('32');
      await page.getByRole('button', { name: 'Save rates' }).click();
      await expect(page.getByTestId('change-review')).toBeVisible();
      const res = await new AxeBuilder({ page }).include('#content').analyze();
      expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
      await noOverflow(page);
    });
  }

  test('overlap blocks save', async ({ page }) => {
    await page.goto(ADMIN);
    await page.getByLabel('Off-peak rate (PKR per kWh)').fill('32');
    for (const [s, e] of [
      ['18', '22'],
      ['20', '23'],
    ]) {
      await page.getByRole('button', { name: 'Add peak window' }).click();
      const n = await page.locator('.k2-row').count();
      await page.getByLabel(`Window ${n} start`).selectOption(s!);
      await page.getByLabel(`Window ${n} end`).selectOption(e!);
    }
    await expect(page.getByText('Peak windows must not overlap')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save rates' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  test('viewer reads the tariff but cannot edit', async ({ page }) => {
    await page.goto(`${TARIFF}&mockRole=viewer`);
    await expect(page.getByLabel('Off-peak rate (PKR per kWh)')).toHaveAttribute('readonly', '');
    await expect(page.getByText(/You can read the tariff but not change it/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save rates' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  for (const [w, h] of SIZES) {
    test(`axe clean at ${w}px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(TARIFF);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tariff');
      const res = await new AxeBuilder({ page }).include('#content').analyze();
      expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
      await noOverflow(page);
    });
  }
});

test.describe('K2 weather location', () => {
  // Deliberate: this describe keeps the ticking fixture clock from support/test (no freezeMockupClock), so the
  // weather "Updated N min ago" text and the test fetch move with time as they do in production.
  test('engineer sets a location and the test fetch shows conditions', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(WEATHER);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Weather location');
    await page.getByRole('button', { name: 'Clear location' }).click();
    await page.getByRole('button', { name: 'Save location' }).click();
    await expect(page.getByText('Location cleared.')).toBeVisible();
    await expect(page.locator('.k2-state')).toHaveText('Not set');

    await page.getByRole('button', { name: 'Use example Lahore' }).click();
    await expect(page.getByLabel('Latitude')).toHaveValue('31.5204');
    await page.getByRole('button', { name: 'Save location' }).click();
    await expect(page.getByText('Location saved.')).toBeVisible();
    await page.getByRole('button', { name: 'Test fetch' }).click();
    await expect(page.getByTestId('weather-conditions')).toContainText('Lahore');
    await expect(page.getByTestId('weather-conditions')).toContainText('°C');
  });

  test('viewer reads the location but cannot edit', async ({ page }) => {
    await page.goto(`${WEATHER}&mockRole=viewer`);
    await expect(page.getByLabel('Place name')).toHaveAttribute('readonly', '');
    await expect(page.getByRole('button', { name: 'Use example Lahore' })).toHaveCount(0);
  });

  for (const [w, h] of SIZES) {
    test(`axe clean at ${w}px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(WEATHER);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Weather location');
      await expect(page.getByTestId('weather-conditions')).toBeVisible();
      const res = await new AxeBuilder({ page }).include('#content').analyze();
      expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
      await noOverflow(page);
    });
  }
});
