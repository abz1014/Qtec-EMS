import { expect, test, type Page } from '@playwright/test';

// A save whose answer is lost may be stored: the page says so, keeps what was typed and sends nothing again.
const LOST =
  'The server did not answer, so we do not know if this was done. Reload the page and check before you try again.';

/** The next call to store a library item answers 502, as from a proxy that lost the server. */
const loseSave = (page: Page) =>
  page.addInitScript(() => sessionStorage.setItem('ems.mock.fail', '/library/items|502|1'));

test('trend builder: Save as whose answer is lost', async ({ page }) => {
  await loseSave(page);
  await page.goto('/trends/new');
  await expect(page.getByRole('checkbox', { name: 'HVAC Plant' })).toBeChecked();
  await page.getByRole('button', { name: 'Plot' }).click();
  await page.getByRole('button', { name: 'Save as' }).click();
  await page.getByRole('textbox', { name: 'Trend name' }).fill('Night load');
  await page.getByRole('button', { name: 'Save', exact: true }).last().click();
  await expect(page.getByRole('alert').filter({ hasText: LOST })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Trend name' })).toHaveValue('Night load');
  await expect(page).toHaveURL(/\/trends\/new/);
});

test('Energy Usage report: Save whose answer is lost', async ({ page }) => {
  await loseSave(page);
  await page.goto('/reports/energy-usage');
  await page.getByRole('button', { name: 'Generate report' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(LOST)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
});

test('on a phone the lost-answer words of a report take a line of their own', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loseSave(page);
  await page.goto('/reports/energy-usage');
  await page.getByRole('button', { name: 'Generate report' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const words = page.getByRole('alert').filter({ hasText: LOST });
  await expect(words).toBeVisible();
  expect((await words.boundingBox())?.width).toBeGreaterThan(250);
});
