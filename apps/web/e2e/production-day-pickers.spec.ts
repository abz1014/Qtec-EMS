import { expect, test, type Page } from '@playwright/test';
import { freezeMockupClock } from './support/clock';

// F-1b: "today" and "yesterday" cut on the production day (06:00 to 06:00), also between midnight and 06:00.
const url = '/dashboards/operations/live?ui=v2&fixture=mockup';

async function open(page: Page, at?: string) {
  await page.setViewportSize({ width: 1366, height: 768 });
  await freezeMockupClock(page);
  if (at) await page.clock.setFixedTime(at);
  await page.goto(url);
}

test.describe('production day in the pickers and Site Now (F-1b)', () => {
  test('in the evening Site Now counts from 06:00 and compares with yesterday up to the same time', async ({
    page,
  }) => {
    await open(page);
    const energy = page.locator('.op-tile').nth(1);
    await expect(energy).toContainText('Energy today (since 06:00)');
    await expect(energy).toContainText('kWh');
    await expect(energy).toContainText(/vs yesterday \(since 06:00\) at the same time/);
  });

  test('at 03:00 site time "today" is still the production day that began yesterday at 06:00', async ({
    page,
  }) => {
    // 03:00 PKT on Fri 4 Dec 2026; the fixture holds readings up to the evening of Thu 3 Dec.
    await open(page, '2026-12-03T22:00:00Z');
    const energy = page.locator('.op-tile').nth(1);
    await expect(energy).toContainText('Energy today (since 06:00)');
    // a calendar-day "today" would hold no reading yet at 03:00 and show a dash; the production day holds Thursday's
    await expect(energy).toContainText(/[1-9][\d,]* kWh/);
  });

  test('the Trends period picker names the day start on "Today" and cuts yesterday at 06:00', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await freezeMockupClock(page);
    await page.goto('/trends/site-load?ui=v2&fixture=mockup');
    const period = page.getByRole('combobox', { name: 'Period' });
    await expect(period.locator('option', { hasText: 'Today (since 06:00)' })).toHaveCount(1);
    await period.selectOption('yesterday');
    await expect(page.locator('.g-sub')).toContainText('02 Dec 2026 06:00');
  });

  test('the trend builder names the day start on "Today" and plots yesterday from 06:00', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await freezeMockupClock(page);
    await page.goto('/trends/new?ui=v2&fixture=mockup');
    const period = page.getByRole('combobox', { name: 'Period' });
    await expect(period.locator('option', { hasText: 'Today (since 06:00)' })).toHaveCount(1);
    await period.selectOption('yesterday');
    await page.getByRole('button', { name: 'Plot' }).click();
    await expect(page.locator('.g-sub')).toContainText('02 Dec 2026 06:00');
  });
});
