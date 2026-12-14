import { expect, test } from './support/test';
import { freezeMockupClock } from './support/clock';
import { gotoWithMockFault } from './support/mockFault';

/**
 * X4.2g: GAP rows of docs/redesign/retire-coverage.md that were fixed in v2.
 * G1: the device page shows the meter's active alarm count. Like the alarm engine tests in v2-retire-coverage.spec.ts
 * it keeps the ticking clock of ./support/test, because the mock engine raises the alarm only after its delay.
 */
test.use({ ui: 'v2' });

test('G1: the device page shows the active alarm count of the meter, and nothing for a quiet one', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto('/diagrams/device/mtr-11');
  await expect(page.getByRole('tab', { name: 'Volts / Amps' })).toBeVisible();
  await expect(page.getByTestId('device-alarm-count')).toHaveCount(0);

  await gotoWithMockFault(page, 'undervoltage', 'mtr-10');
  await page.goto('/diagrams/device/mtr-10');
  const pill = page.getByTestId('device-alarm-count');
  await expect(pill).toHaveText('1 active alarm', { timeout: 40_000 });
  await expect(pill).toHaveAttribute('href', '/alarms/active?source=mtr-10');
  await page.goto('/diagrams/device/mtr-11');
  await expect(page.getByRole('tab', { name: 'Volts / Amps' })).toBeVisible();
  await expect(page.getByTestId('device-alarm-count')).toHaveCount(0);
});

test.describe('frozen clock', () => {
  test.beforeEach(async ({ page }) => {
    await freezeMockupClock(page);
  });

  test('G4: Status Table links to the page of an unassigned meter, which shows it as Unassigned', async ({
    page,
  }) => {
    await page.goto('/dashboards/plant-energy/status');
    await page
      .getByRole('link', { name: /Workshop/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\/diagrams\/device\/mtr-13/);
    await expect(page.getByRole('heading', { level: 2, name: 'Workshop' })).toBeVisible();
    await expect(page.getByText('Meter not found')).toHaveCount(0);
    const crumb = page.getByRole('navigation', { name: 'Breadcrumb' });
    await expect(crumb).toContainText('Unassigned');
    // "Unassigned" is a place that does not exist on the diagram, so it is text, not a link (L5.1).
    await expect(crumb.getByRole('link', { name: 'Unassigned' })).toHaveCount(0);
    await expect(crumb.getByRole('link')).toHaveCount(1);
    await expect(page.locator('.dv-title .dg2-pill.bad')).toHaveText('Offline');
    await expect(
      page.getByRole('status').filter({ hasText: 'Meter offline - last seen' }),
    ).toContainText('06:55');
    await expect(page.getByRole('tab', { name: 'Volts / Amps' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    // A retired meter keeps "Meter not found".
    await page.goto('/diagrams/device/does-not-exist');
    await expect(page.getByText('Meter not found')).toBeVisible();
  });

  test('G3: an engineer copies a system dashboard to Shared Dashboards and it is listed there', async ({
    page,
  }) => {
    await page.goto('/dashboards/plant-energy/summary?mockRole=engineer');
    await page.getByRole('button', { name: 'More actions for Plant Summary' }).click();
    await page.getByRole('menuitem', { name: 'Copy to Shared Dashboards' }).click();
    await expect(page).toHaveURL(/\/dashboards\/my\/[^/?]+/);
    await expect(page.locator('.pl-private .pl-chip')).toHaveText('Shared');
    const lib = page.locator('#library');
    await expect(lib.getByText('Copy of Plant Summary')).toBeVisible();
    const stored = await page.evaluate(
      () =>
        JSON.parse(localStorage.getItem('qtech.mock.library') ?? '[]') as {
          scope: string;
          name: string;
        }[],
    );
    expect(stored.find((i) => i.name === 'Copy of Plant Summary')!.scope).toBe('shared');
  });

  test('G3: an operator sees Copy to Shared Dashboards disabled, with the reason', async ({
    page,
  }) => {
    await page.goto('/dashboards/plant-energy/summary?mockRole=operator');
    await page.getByRole('button', { name: 'More actions for Plant Summary' }).click();
    const item = page.getByRole('menuitem', { name: /^Copy to Shared Dashboards/ });
    await expect(item).toBeDisabled();
    await expect(item).toHaveText('Copy to Shared Dashboards (engineers and admins only)');
    await expect(item).toHaveAttribute(
      'title',
      'Only engineers and admins can save shared dashboards.',
    );
    await expect(page.getByRole('menuitem', { name: 'Copy to My Dashboards' })).toBeEnabled();
  });
});
