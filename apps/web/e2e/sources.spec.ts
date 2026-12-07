import { expect, test } from './support/test';
import { settle, watchPage } from './support/watch';

// /dev/sources belongs to no tab, so it always renders in ShellV1 whatever the mode; v1 states that.
test.use({ ui: 'v1' });

test('mock mode renders the sources picker and resolves a selection', async ({ page }) => {
  const seen = watchPage(page);
  await page.goto('/dev/sources');
  await settle(page);
  const tree = page.getByRole('tree', { name: 'Sources' });
  await expect(tree).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: 'Demo Plant' })).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: /^Unassigned/ })).toBeVisible();
  await tree.getByRole('treeitem', { name: /^Production/ }).click();
  await expect(page.getByText('sum of 1 meter')).toBeVisible();
  expect(seen.consoleEntries).toEqual([]);
});
