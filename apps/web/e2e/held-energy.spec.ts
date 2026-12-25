import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './support/test';

// MK-5: Setup > Held readings and the note on totals (mock API: two jumps are held when a page loads).
test.use({ ui: 'v2' });

const SIZES = [
  [1920, 1080],
  [390, 844],
] as const;

async function noOverflow(page: Page) {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over).toBeLessThanOrEqual(0);
}

async function noViolations(page: Page) {
  const scan = await new AxeBuilder({ page }).include('.su-frame').analyze();
  expect(scan.violations.map((v) => `${v.id}: ${v.nodes[0]?.target.join(' ')}`)).toEqual([]);
}

for (const [width, height] of SIZES) {
  test(`held readings: list, decide by keyboard, log at ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    await page.goto('/setup/held-energy');
    const table = page.getByRole('table', { name: 'Readings waiting for review, oldest first' });
    await expect(table.getByRole('row')).toHaveCount(3);
    await noOverflow(page);
    await noViolations(page);
    await page.screenshot({ path: info.outputPath(`list-${width}.png`), fullPage: true });

    await table.getByRole('button', { name: /^Review HVAC Plant/ }).press('Enter');
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    await expect(page.getByText(/The counter rose by 900 kWh in 1 minute/)).toBeVisible();
    await page.getByRole('radio', { name: /^Reject/ }).press('Space');
    await page.getByRole('radio', { name: /^After the jump/ }).press('Space');
    await page.getByLabel('Note (required): why').fill('Spike on the meter');
    await noOverflow(page);
    await noViolations(page);
    await page.screenshot({ path: info.outputPath(`detail-${width}.png`), fullPage: true });
    await page.getByRole('button', { name: 'Save decision' }).press('Enter');
    await expect(page.locator('.hr-banner.ok')).toContainText('Totals are normally right by about');

    await page.getByRole('button', { name: 'Back to the list' }).click();
    await expect(table.getByRole('row')).toHaveCount(2);
    await page.getByRole('button', { name: 'Decisions' }).click();
    const log = page.getByRole('table', { name: 'Log of decisions, newest first' });
    await expect(log).toContainText('Spike on the meter');
    await noOverflow(page);
    await noViolations(page);
  });

  test(`the note on dashboard totals at ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    await page.goto('/dashboards/plant-energy/ranking');
    const note = page.getByTestId('held-note').first();
    await expect(note).toContainText('Energy held for review');
    await noOverflow(page);
    await page.screenshot({ path: info.outputPath(`note-${width}.png`) });
    await note.getByRole('link', { name: 'Review held readings' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Held energy readings');
  });
}

test('a viewer sees the note and the list but no way to decide', async ({ page }) => {
  await page.goto('/dashboards/plant-energy/ranking?mockRole=viewer');
  const note = page.getByTestId('held-note').first();
  await expect(note).toContainText('Energy held for review');
  await expect(note.getByRole('link')).toHaveCount(0);
  await page.goto('/setup/held-energy');
  await expect(page.getByRole('button', { name: /^View / })).toHaveCount(2);
  await expect(page.getByRole('button', { name: /^Review / })).toHaveCount(0);
});
