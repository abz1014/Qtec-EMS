import { expect, test } from './support/test';
import { NAV_LABELS, ROUTES, V2_NAV_LABELS, V2_ROUTES, type AppRoute } from './support/routes';
import { freezeMockupClock } from './support/clock';
import { seedQaLibrary } from './support/qaLibrary';
import { settle, watchPage } from './support/watch';

const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every page renders with its heading, no error boundary, no console noise and no failed request. */
function renderCases(routes: AppRoute[], v2: boolean) {
  // Pages that need a higher role or a signed-out session are covered by auth.spec.ts and the QA role matrix.
  for (const route of routes.filter((r) => !r.signedOut && !r.minRole)) {
    test(`renders ${route.path}`, async ({ page }) => {
      if (v2) await freezeMockupClock(page);
      if (v2) await seedQaLibrary(page);
      const seen = watchPage(page);
      await page.goto(route.path);
      await settle(page);

      await expect(page).toHaveURL(new RegExp(`${escapeRe(route.path)}$`));
      const h1 = page.getByRole('heading', { level: 1 }).first();
      await expect(h1).toHaveText(route.heading);
      await expect(v2 ? page.getByTestId('shell-v2') : page.locator('main#main')).toBeVisible();

      // No error boundary: React Router default or a custom "something went wrong" screen.
      await expect(page.getByText('Unexpected Application Error')).toHaveCount(0);
      await expect(page.getByText(/something went wrong/i)).toHaveCount(0);
      await expect(page.locator('[data-error-boundary]')).toHaveCount(0);

      expect(seen.consoleEntries, 'console errors/warnings').toEqual([]);
      expect(seen.networkEntries, 'failed requests').toEqual([]);
    });
  }
}

test.describe('v2 mode', () => {
  test.use({ ui: 'v2' });
  renderCases(V2_ROUTES, true);

  test('shell chrome is present on every activity', async ({ page }) => {
    await freezeMockupClock(page);
    await page.goto('/dashboards/plant-energy/summary');
    const nav = page.getByRole('navigation', { name: 'Main' });
    for (const label of V2_NAV_LABELS)
      await expect(nav.getByRole('link', { name: label, exact: true })).toBeVisible();
    await expect(page.getByText('Q-Tech EMS', { exact: true })).toBeVisible();
  });

  test('active activity is marked with aria-current', async ({ page }) => {
    await freezeMockupClock(page);
    for (const [path, label] of [
      ['/dashboards/plant-energy/summary', 'DASHBOARDS'],
      ['/trends/site-load', 'TRENDS'],
      ['/alarms/events', 'ALARMS'],
      ['/reports/energy-usage', 'REPORTS'],
      ['/saved-reports', 'SAVED REPORTS'],
      ['/diagrams/one-line', 'DIAGRAMS'],
      ['/diagrams/device/mtr-10', 'DIAGRAMS'],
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
    await freezeMockupClock(page);
    await page.goto('/diagrams/device/does-not-exist');
    await expect(page.getByTestId('shell-v2')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Meter not found' })).toBeVisible();
    await expect(page.getByText('No active meter "does-not-exist" in the hierarchy')).toBeVisible();
    await expect(page.getByText('Unexpected Application Error')).toHaveCount(0);
  });
});

test.describe('v1 mode', () => {
  test.use({ ui: 'v1' });
  // A smaller loop: the legacy screens are deleted in Wave 4.
  renderCases(
    ROUTES.filter((r) =>
      [
        'dashboards',
        'diagrams-landing',
        'device-online',
        'trends-energy',
        'alarms-active',
        'saved-reports',
        'setup-hierarchy',
        'account',
      ].includes(r.name),
    ),
    false,
  );

  test('shell chrome is present on every activity', async ({ page }) => {
    await page.goto('/dashboards');
    const nav = page.getByRole('navigation', { name: 'Main' });
    for (const label of NAV_LABELS)
      await expect(nav.getByRole('link', { name: label, exact: true })).toBeVisible();
    await expect(page.getByText('Q-Tech EMS', { exact: true })).toBeVisible();
  });

  test('unknown device shows a not-found state, not a crash', async ({ page }) => {
    await page.goto('/diagrams/devices/does-not-exist');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meter not found');
    await expect(page.getByText('Unexpected Application Error')).toHaveCount(0);
  });
});
