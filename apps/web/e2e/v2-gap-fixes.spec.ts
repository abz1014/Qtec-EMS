import { expect, test } from './support/test';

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

  await page.goto('/?mockFault=undervoltage:mtr-10');
  await page.goto('/diagrams/device/mtr-10');
  const pill = page.getByTestId('device-alarm-count');
  await expect(pill).toHaveText('1 active alarm', { timeout: 40_000 });
  await expect(pill).toHaveAttribute('href', '/alarms/active');
  await page.goto('/diagrams/device/mtr-11');
  await expect(page.getByRole('tab', { name: 'Volts / Amps' })).toBeVisible();
  await expect(page.getByTestId('device-alarm-count')).toHaveCount(0);
});
