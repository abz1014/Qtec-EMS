import { expect, test, type Page } from './support/test';

// Folders of stored dashboards in the library panel (DEV-046). The mock's shared dashboard is in folder "Demo".
test.use({ ui: 'v2' });

const SUMMARY = '/dashboards/plant-energy/summary';
const WHY = 'Your role cannot change library items.';

const lib = (page: Page) => page.locator('#library');
const shown = (page: Page) => lib(page).locator('.lib-backname');
const row = (page: Page, name: string) => lib(page).getByRole('link', { name: new RegExp(name) });
const folderRow = (page: Page, name: string) =>
  lib(page).locator('.lib-row.folder').filter({ hasText: name });
const newFolder = (page: Page) =>
  lib(page).locator('.lib-foot-btns').getByRole('button', { name: 'New folder' });
const back = (page: Page) => lib(page).getByRole('button', { name: 'Back' }).click();

async function rowMenu(page: Page, name: string, entry: string) {
  await lib(page)
    .getByRole('button', { name: `More actions for ${name}` })
    .click();
  await page.getByRole('menuitem', { name: entry, exact: true }).click();
}

async function move(page: Page, name: string, folder: string) {
  await rowMenu(page, name, 'Move to folder');
  const dialog = page.getByRole('dialog', { name: 'Move to folder' });
  await dialog.getByRole('radio', { name: folder, exact: true }).check();
  await dialog.getByRole('button', { name: 'Move' }).click();
  await expect(dialog).toBeHidden();
}

test('create a folder, reload, move a dashboard in, move all out and the folder is gone', async ({
  page,
}) => {
  await page.goto(SUMMARY);
  await expect(newFolder(page)).toBeEnabled();
  await newFolder(page).focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'New folder' });
  await expect(dialog.getByRole('textbox', { name: 'Folder name' })).toBeFocused();
  await dialog.getByRole('textbox', { name: 'Folder name' }).fill('Pumps');
  await dialog.getByRole('textbox', { name: 'Name of its first dashboard' }).fill('Pump one');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(page).toHaveURL(/\/dashboards\/my\/[^/?]+\?edit=1$/);
  await page.getByRole('button', { name: 'Cancel editing' }).click();
  const url = page.url();
  await page.reload();
  await expect(shown(page)).toHaveText('Pumps');
  await expect(row(page, 'Pump one')).toHaveAttribute('aria-current', 'page');

  await lib(page).locator('.lib-foot-btns').getByRole('button', { name: 'New dashboard' }).click();
  const made = page.getByRole('dialog', { name: 'New dashboard' });
  await made.getByRole('textbox', { name: 'Name' }).fill('Loose');
  await made.getByRole('button', { name: 'Create' }).click();
  await page.getByRole('button', { name: 'Cancel editing' }).click();
  await expect(shown(page)).toHaveText('3 - My Dashboards');
  await move(page, 'Loose', 'Pumps');
  await expect(shown(page)).toHaveText('Pumps');
  await expect(row(page, 'Loose')).toBeVisible();
  await expect(row(page, 'Pump one')).toBeVisible();

  await move(page, 'Loose', 'My Dashboards (no folder)');
  await expect(shown(page)).toHaveText('3 - My Dashboards');
  await back(page);
  await folderRow(page, 'Pumps').click();
  await move(page, 'Pump one', 'My Dashboards (no folder)');
  // the folder is gone: the open dashboard ("Loose") says which folder is shown
  await expect(shown(page)).toHaveText('3 - My Dashboards');
  await back(page);
  await expect(folderRow(page, 'Demo')).toBeVisible();
  await expect(folderRow(page, 'Pumps')).toHaveCount(0);
  await page.goto(url);
  await expect(row(page, 'Pump one')).toHaveAttribute('aria-current', 'page');
});

test('viewer: "New folder" and "Move to folder" are off', async ({ page }) => {
  await page.goto('/dashboards/my/demo-operations-overview?mockRole=viewer');
  await expect(shown(page)).toHaveText('Demo');
  await expect(newFolder(page)).toHaveAttribute('title', WHY);
  await expect(newFolder(page)).toBeDisabled();
  await page.getByRole('button', { name: 'Library options' }).click();
  await expect(page.getByRole('menuitem', { name: 'New folder' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await lib(page).getByRole('button', { name: 'More actions for Operations overview' }).click();
  await expect(page.getByRole('menuitem', { name: /^Move to folder/ })).toBeDisabled();
});
