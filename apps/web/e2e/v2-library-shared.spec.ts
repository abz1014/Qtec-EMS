import { expect, test, type Page } from './support/test';
import { freezeMockupClock } from './support/clock';

// L5.3 / DEV-044: on a shared library item, Rename and Delete need `library.write.shared` (engineer, admin).
// The mock API serves one shared dashboard ("Operations overview") and switches role with `?mockRole=`.
test.use({ ui: 'v2' });
test.beforeEach(async ({ page }) => {
  await freezeMockupClock(page);
});

const REASON = 'Only engineers and admins can change shared dashboards.';

async function openSharedMenu(page: Page, role: string) {
  await page.goto(`/dashboards/my/demo-operations-overview?ui=v2&fixture=mockup&mockRole=${role}`);
  await page.getByRole('button', { name: 'More actions for Operations overview' }).click();
  return page.getByRole('menu', { name: 'More actions for Operations overview' });
}

for (const role of ['viewer', 'operator']) {
  test(`${role}: Rename and Delete on a shared item are disabled with the reason`, async ({
    page,
  }) => {
    const menu = await openSharedMenu(page, role);
    for (const name of [/^Rename/, /^Delete/]) {
      const item = menu.getByRole('menuitem', { name });
      await expect(item).toBeDisabled();
      await expect(item).toHaveAttribute('title', REASON);
      await expect(item).toContainText('engineers and admins only');
    }
  });
}

for (const role of ['engineer', 'admin']) {
  test(`${role}: Rename and Delete on a shared item are enabled`, async ({ page }) => {
    const menu = await openSharedMenu(page, role);
    for (const name of ['Rename', 'Delete']) {
      const item = menu.getByRole('menuitem', { name, exact: true });
      await expect(item).toBeEnabled();
      await expect(item).not.toHaveAttribute('title', /.+/);
    }
  });
}
