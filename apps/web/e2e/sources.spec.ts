import { expect, test } from '@playwright/test';
import { settle, watchPage } from './support/watch';

test('mock mode renders the sources picker and resolves a selection', async ({ page }) => {
  const seen = watchPage(page);
  await page.goto('/dev/sources');
  await settle(page);
  const tree = page.getByRole('tree', { name: 'Sources' });
  await expect(tree).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: 'Demo Plant' })).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: /^Unassigned/ })).toBeVisible();
  await tree
    .getByRole('treeitem', { name: /^Production/ })
    .locator('> .q-tree-row')
    .click();
  await expect(page.getByText('sum of 1 meter')).toBeVisible();
  expect(seen.consoleEntries).toEqual([]);
});
