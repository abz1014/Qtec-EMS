import { expect, test } from '@playwright/test';
import { NAV_LABELS, ROUTES } from './support/routes';
import { settle, watchPage } from './support/watch';

const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Pages that need a higher role or a signed-out session are covered by auth.spec.ts and the QA role matrix.
for (const route of ROUTES.filter((r) => !r.signedOut && !r.minRole)) {
  test(`renders ${route.path}`, async ({ page }) => {
    const seen = watchPage(page);
    await page.goto(route.path);
    await settle(page);

    await expect(page).toHaveURL(new RegExp(`${escapeRe(route.path)}$`));
    const h1 = page.getByRole('heading', { level: 1 }).first();
    await expect(h1).toHaveText(route.heading);
    await expect(page.locator('main#main')).toBeVisible();

    // No error boundary: React Router default or a custom "something went wrong" screen.
    await expect(page.getByText('Unexpected Application Error')).toHaveCount(0);
    await expect(page.getByText(/something went wrong/i)).toHaveCount(0);
    await expect(page.locator('[data-error-boundary]')).toHaveCount(0);

    expect(seen.consoleEntries, 'console errors/warnings').toEqual([]);
    expect(seen.networkEntries, 'failed requests').toEqual([]);
  });
}

test('shell chrome is present on every activity', async ({ page }) => {
  await page.goto('/dashboards');
  const nav = page.getByRole('navigation', { name: 'Main' });
  for (const label of NAV_LABELS)
    await expect(nav.getByRole('link', { name: label, exact: true })).toBeVisible();
  await expect(page.getByText('Q-Tech EMS', { exact: true })).toBeVisible();
});

test('active activity is marked with aria-current', async ({ page }) => {
  for (const [path, label] of [
    ['/dashboards', 'Dashboards'],
    ['/trends/energy', 'Trends'],
    ['/alarms/events', 'Alarms'],
    ['/reports', 'Reports'],
    ['/saved-reports', 'Saved Reports'],
    ['/diagrams', 'Diagrams'],
    ['/diagrams/devices/mtr-10', 'Diagrams'],
  ] as const) {
    await page.goto(path);
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav.getByRole('link', { name: label, exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
  }
});

test('unknown device shows a not-found state, not a crash', async ({ page }) => {
  await page.goto('/diagrams/devices/does-not-exist');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meter not found');
  await expect(page.getByText('Unexpected Application Error')).toHaveCount(0);
});
