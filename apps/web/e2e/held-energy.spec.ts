import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './support/test';

// MK-5: Setup > Held readings and the note on totals (mock API: six jumps are held when a page loads).
test.use({ ui: 'v2' });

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

async function noViolations(page: Page, scope = '.su-frame') {
  const scan = await new AxeBuilder({ page }).include(scope).analyze();
  expect(scan.violations.map((v) => `${v.id}: ${v.nodes[0]?.target.join(' ')}`)).toEqual([]);
}

for (const [width, height] of SIZES) {
  test(`held readings: list, decide by keyboard, log at ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    await page.goto('/setup/held-energy');
    const table = page.getByRole('table', { name: 'Readings waiting for review, oldest first' });
    await expect(table.getByRole('row')).toHaveCount(7);
    await noOverflow(page);
    await noViolations(page);
    await page.screenshot({ path: info.outputPath(`list-${width}.png`), fullPage: true });

    await table.getByRole('button', { name: /^Review Compressor Room/ }).press('Enter');
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    await expect(page.getByText(/The counter jumped by 9,000 kWh in 6 hours/)).toBeVisible();
    await page.getByRole('radio', { name: /^Reject/ }).press('Space');
    await page.getByRole('radio', { name: /^After the jump/ }).press('Space');
    await page.getByLabel('Note (required): why').fill('Spike on the meter');
    await noOverflow(page);
    await noViolations(page);
    await page.screenshot({ path: info.outputPath(`detail-${width}.png`), fullPage: true });
    await page.getByRole('button', { name: 'Save decision' }).press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Reject this reading?' });
    await expect(dialog).toContainText('This decision is final.');
    await noViolations(page, '[role="dialog"]');
    await page.screenshot({ path: info.outputPath(`confirm-${width}.png`) });
    await dialog.getByRole('button', { name: 'Yes, reject' }).press('Enter');
    await expect(page.locator('.hr-banner.ok')).toContainText(
      'Totals are normally updated within about 15 minutes.',
    );

    await page.getByRole('button', { name: 'Back to the list' }).click();
    await expect(table.getByRole('row')).toHaveCount(6);
    await page.getByRole('button', { name: 'Reviewed', exact: true }).click();
    const log = page.getByRole('table', { name: 'Reviewed readings, newest decision first' });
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

test('the gear shows how many wait, on any page', async ({ page }) => {
  await page.goto('/dashboards/plant-energy/ranking');
  const gear = page.getByRole('link', { name: 'Setup', exact: true });
  await expect(gear).toHaveAccessibleDescription('6 held readings waiting for review');
  await expect(page.locator('.tb-count')).toHaveText('6');
});

for (const role of ['operator', 'admin'] as const) {
  test(`held readings as ${role}`, async ({ page }) => {
    await page.goto(`/setup/held-energy?mockRole=${role}`);
    const verb = role === 'admin' ? /^Review / : /^View /;
    await expect(page.getByRole('button', { name: verb })).toHaveCount(6);
  });
}

test('a viewer sees the note and the list but no way to decide', async ({ page }) => {
  await page.goto('/dashboards/plant-energy/ranking?mockRole=viewer');
  const note = page.getByTestId('held-note').first();
  await expect(note).toContainText('Energy held for review');
  await expect(note.getByRole('link')).toHaveCount(0);
  await page.goto('/setup/held-energy');
  await expect(page.getByRole('button', { name: /^View / })).toHaveCount(6);
  await expect(page.getByRole('button', { name: /^Review / })).toHaveCount(0);
});
