import { expect, test } from './support/test';

// Screen deleted in Wave 4: stays on the legacy UI until then.
test.use({ ui: 'v1' });

/** B-2: a total over several meters where one has no data says so, and the remainder is a dash. */
test('a meter without data is named next to the total and the unmetered figure is a dash', async ({
  page,
}) => {
  await page.goto('/trends/energy');
  const table = page.getByRole('table');
  await expect(table).toBeVisible();
  // all meters answer: no note, and a real unmetered figure
  await expect(page.getByTestId('coverage-note')).toHaveCount(0);
  await expect(table.getByRole('row', { name: /Unmetered \/ loss/ })).toContainText('kWh');

  // HVAC Plant stops answering and records nothing; another range asks the server again
  await page.evaluate(() => {
    const m = (
      window as unknown as {
        __qtecMock: {
          setOnline: (id: string, on: boolean) => void;
          setNoData: (id: string, on: boolean) => void;
        };
      }
    ).__qtecMock;
    m.setOnline('mtr-12', false);
    m.setNoData('mtr-12', true);
  });
  await page.getByRole('radio', { name: 'Last 7 days' }).click();

  // visible text (not only a tooltip), so a screen reader reads it with the total
  const metered = table.getByRole('row', { name: /Metered total/ });
  await expect(metered).toContainText('data from 1 of 2 meters (HVAC Plant: communication lost)');
  const row = table.getByRole('row', { name: /Unmetered \/ loss/ });
  await expect(row).toContainText('data from 2 of 3 meters (HVAC Plant: communication lost)');
  await expect(row).toContainText('—');
  await expect(row).not.toContainText(/\d\s*kWh/);
});
