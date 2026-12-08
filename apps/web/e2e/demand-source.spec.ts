import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './support/test';
import { settle, watchPage } from './support/watch';
import { freezeMockupClock } from './support/clock';

// No v2 page for alarm rules yet (R13): it renders inside the v2 shell.
test.use({ ui: 'v2' });

/**
 * Demand source on the alarm rules page (/setup/alarms), mock build: sum all incomers (default) or pin one
 * meter, the picker (live meters under the rule node, by name), saving through PATCH and the saved message,
 * the read-only viewer, axe, and fixture mode. The API 400 and the unresolved warning are covered in vitest.
 * Run on its own port: E2E_PORT=4871 pnpm exec playwright test demand-source --workers=1.
 */
test.beforeEach(async ({ page }) => {
  await freezeMockupClock(page);
});

const site = (page: Page) =>
  page.getByRole('region', { name: 'Demand rule Site demand (MDI), Whole site' });

test('an engineer pins one meter on the site demand rule and the choice is kept', async ({
  page,
}) => {
  const seen = watchPage(page);
  await page.goto('/setup/alarms');
  await settle(page);
  const card = site(page);
  await expect(card.getByRole('radio', { name: 'Sum all incomers' })).toBeChecked();
  await card.getByRole('radio', { name: 'Specific meter' }).check();
  const picker = card.getByRole('combobox', { name: 'Meter' });
  await expect(picker.getByRole('option')).toHaveText([
    'Choose a meter',
    'Main Incomer',
    'Compressor Room',
    'HVAC Plant',
    'Workshop',
  ]);
  await expect(picker.locator('optgroup[label="Unassigned"]')).toHaveCount(1);
  await picker.selectOption({ label: 'Main Incomer' });
  await card.getByRole('button', { name: /Save demand rule/ }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  // The mock lives in the page: come back through the app.
  await page
    .getByRole('navigation', { name: 'Setup' })
    .getByRole('link', { name: 'Hierarchy' })
    .click();
  await page
    .getByRole('navigation', { name: 'Setup' })
    .getByRole('link', { name: 'Alarm rules' })
    .click();
  await settle(page);
  const again = site(page);
  await expect(again.getByRole('radio', { name: 'Specific meter' })).toBeChecked();
  await expect(again.getByRole('combobox', { name: 'Meter' })).toHaveValue('mtr-10');
  expect(seen.consoleEntries).toEqual([]);
});

test('a rule on Utilities offers its live meter only; the retired one is never listed', async ({
  page,
}) => {
  await page.goto('/setup/alarms');
  await settle(page);
  const add = page.getByRole('region', { name: 'Add a demand rule' });
  await add.getByRole('textbox', { name: 'Name' }).fill('Utilities demand');
  await add.getByRole('combobox', { name: 'Applies to' }).selectOption({ label: 'Utilities' });
  await add.getByRole('radio', { name: 'Specific meter' }).check();
  await expect(add.getByRole('combobox', { name: 'Meter' }).getByRole('option')).toHaveText([
    'Choose a meter',
    'HVAC Plant',
  ]);
  await add.getByRole('combobox', { name: 'Meter' }).selectOption({ label: 'HVAC Plant' });
  await add.getByRole('button', { name: 'Add demand rule' }).click();
  await expect(
    page.getByRole('region', { name: 'Demand rule Utilities demand, Utilities' }),
  ).toBeVisible();
});

test('viewer reads the demand source but cannot change it', async ({ page }) => {
  await page.goto('/setup/alarms?mockRole=viewer');
  await settle(page);
  await expect(site(page).getByRole('radio', { name: 'Specific meter' })).toBeDisabled();
  await expect(site(page).getByRole('button', { name: /Save demand rule/ })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
});

test('the page has no axe violations with a meter picker open', async ({ page }) => {
  await page.goto('/setup/alarms');
  await settle(page);
  await site(page).getByRole('radio', { name: 'Specific meter' }).check();
  const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(res.violations).toEqual([]);
});

test('the page has no axe violations at 390 px with the delete dialog open', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/setup/alarms');
  await settle(page);
  await site(page)
    .getByRole('button', { name: /Delete demand rule/ })
    .click();
  await expect(page.getByRole('dialog', { name: 'Delete this rule?' })).toBeVisible();
  const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(res.violations).toEqual([]);
});

test('deleting a demand rule asks first', async ({ page }) => {
  await page.goto('/setup/alarms');
  await settle(page);
  await site(page)
    .getByRole('button', { name: /Delete demand rule/ })
    .click();
  const dlg = page.getByRole('dialog', { name: 'Delete this rule?' });
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(site(page)).toBeVisible();
  await site(page)
    .getByRole('button', { name: /Delete demand rule/ })
    .click();
  await dlg.getByRole('button', { name: 'Delete' }).click();
  await expect(site(page)).toHaveCount(0);
});

test('works on the mockup fixture data too', async ({ page }) => {
  await page.goto('/setup/alarms?fixture=mockup');
  await settle(page);
  const card = site(page);
  await expect(card.getByRole('radio', { name: 'Sum all incomers' })).toBeChecked();
  await card.getByRole('radio', { name: 'Specific meter' }).check();
  const options = card.getByRole('combobox', { name: 'Meter' }).getByRole('option');
  expect(await options.count()).toBeGreaterThan(1);
});
