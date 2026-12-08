import { expect, test } from '@playwright/test';
import { settle } from './support/watch';

// X3Q-P3-01: after opening Plant - Status Table, a library link or a top tab changed the URL but the main
// area kept showing the Status Table until a full reload.
test.describe('leaving the Status Table', () => {
  test('a library link and a top tab show the next page', async ({ page }) => {
    await page.goto('/dashboards/plant-energy/status');
    await settle(page);
    await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText(
      'Plant - Status Table',
    );

    await page.getByRole('link', { name: /^1 - Plant Summary/ }).click();
    await expect(page).toHaveURL(/\/dashboards\/plant-energy\/summary$/);
    await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText('Plant Summary');

    await page.goto('/dashboards/plant-energy/status');
    await settle(page);
    await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText(
      'Plant - Status Table',
    );
    await page.getByRole('link', { name: 'ALARMS' }).first().click();
    await expect(page).toHaveURL(/\/alarms\//);
    await expect(page.getByRole('heading', { level: 1 }).first()).not.toHaveText(
      'Plant - Status Table',
    );
    await expect(page.getByText('Meter Status')).toHaveCount(0);
  });
});

// No dashboard or diagram page may trap navigation: from each one a top tab must show the next page.
const PAGES = [
  ...['summary', 'annual', 'last30', 'cost', 'ranking', 'heatmaps', 'sankey', 'status'].map(
    (i) => `/dashboards/plant-energy/${i}`,
  ),
  ...['live', 'pq', 'balance', 'health'].map((i) => `/dashboards/operations/${i}`),
  '/dashboards/my/copy-summary',
  '/diagrams/one-line',
  '/diagrams/comms',
  '/diagrams/meter-list',
  '/diagrams/device/mtr-10',
];

for (const path of PAGES) {
  test(`${path} does not trap navigation`, async ({ page }) => {
    await page.goto(path);
    await settle(page);
    await page.getByRole('link', { name: 'REPORTS' }).first().click();
    await expect(page).toHaveURL(/\/reports\/energy-usage$/);
    await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText('Energy Usage');
  });
}
