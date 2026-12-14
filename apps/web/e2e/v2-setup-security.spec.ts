import AxeBuilder from '@axe-core/playwright';
import { freezeMockupClock } from './support/clock';
import { expect, test } from './support/test';
import { settle } from './support/watch';

// B4.3b: Setup > Security (admin only), on the mock API. The mock keeps saved values in the tab's sessionStorage,
// so a reload shows what the API would return.
test.use({ ui: 'v2' });
const PATH = '/setup/security?mockRole=admin';
const SIZES = [
  { width: 1366, height: 768 },
  { width: 390, height: 844 },
] as const;

test.beforeEach(async ({ page }) => {
  await freezeMockupClock(page);
});

test('an admin saves a valid value and a reload shows it', async ({ page }) => {
  await page.goto(PATH);
  await settle(page);
  const lockout = page.getByLabel('Failed sign-ins before lockout');
  await expect(lockout).toHaveValue('5');
  const save = page.getByRole('button', { name: 'Save settings' });
  await expect(save).toHaveAttribute('aria-disabled', 'true');
  await lockout.fill('8');
  await page.getByLabel('Keep audit log (days)').fill('365');
  await expect(save).not.toHaveAttribute('aria-disabled', 'true');
  await save.click();
  await expect(page.getByText('Security settings saved.')).toBeVisible();
  await page.reload();
  await settle(page);
  await expect(page.getByLabel('Failed sign-ins before lockout')).toHaveValue('8');
  await expect(page.getByLabel('Keep audit log (days)')).toHaveValue('365');
});

test('an out-of-range value shows the bound and disables Save', async ({ page }) => {
  await page.goto(PATH);
  await settle(page);
  await page.getByLabel('Minimum password length').fill('4');
  await expect(page.getByText('Enter a whole number from 8 to 128')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save settings' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.getByLabel('Minimum password length').fill('12');
  await expect(page.getByText('Enter a whole number from 8 to 128')).toHaveCount(0);
  await page.getByLabel('Sign out after idle (minutes)').fill('100000');
  await expect(
    page.getByText("Above this system's limit of 720 minutes; lower it or leave blank"),
  ).toBeVisible();
});

test('the audit retention field carries the export warning', async ({ page }) => {
  await page.goto(PATH);
  await settle(page);
  await expect(page.getByLabel('Keep audit log (days)')).toHaveAccessibleDescription(
    /Export the audit log before lowering this value/,
  );
});

test('report files field saves, and the audit minimum shows its bound message', async ({
  page,
}) => {
  await page.goto(PATH);
  await settle(page);
  const report = page.getByLabel('Keep report files (days)');
  await expect(report).toHaveValue('90');
  await expect(report).toHaveAccessibleDescription(
    /Report files older than this are deleted at 02:00\./,
  );
  await page.getByLabel('Keep audit log (days)').fill('10');
  await expect(
    page.getByText('Enter a whole number from 30 to 36,500, or leave blank'),
  ).toBeVisible();
  await page.getByLabel('Keep audit log (days)').fill('');
  await report.fill('30');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Security settings saved.')).toBeVisible();
  await page.reload();
  await settle(page);
  await expect(page.getByLabel('Keep report files (days)')).toHaveValue('30');
});

test('an engineer gets the access-denied heading and the Setup tile is hidden', async ({
  page,
}) => {
  await page.goto('/setup/security?mockRole=engineer');
  await expect(
    page.getByRole('heading', { name: 'You do not have access to this page' }),
  ).toBeVisible();
  await page.goto('/setup?mockRole=engineer');
  const tiles = page.getByRole('region', { name: 'More setup' });
  await expect(tiles).toBeVisible();
  await expect(tiles.getByRole('link', { name: /Security/ })).toHaveCount(0);
});

test('the Setup home tile opens the page for an admin', async ({ page }) => {
  await page.goto('/setup?mockRole=admin');
  await page
    .getByRole('region', { name: 'More setup' })
    .getByRole('link', { name: /Security/ })
    .click();
  await expect(page).toHaveURL(/\/setup\/security/);
  await expect(page.getByRole('heading', { level: 1, name: 'Security' })).toBeVisible();
});

for (const size of SIZES) {
  test(`axe is clean, and the page does not scroll sideways, at ${size.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await page.goto(PATH);
    await settle(page);
    await expect(page.getByLabel('Minimum password length')).toBeVisible();
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(over).toBeLessThanOrEqual(0);
    const res = await new AxeBuilder({ page }).analyze();
    expect(res.violations.map((v) => v.id)).toEqual([]);
    // an invalid field (error text, aria-invalid) is clean too
    await page.getByLabel('Minimum password length').fill('3');
    await expect(page.getByText('Enter a whole number from 8 to 128')).toBeVisible();
    const bad = await new AxeBuilder({ page }).analyze();
    expect(bad.violations.map((v) => v.id)).toEqual([]);
  });
}
