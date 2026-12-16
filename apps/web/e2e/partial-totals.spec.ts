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

  const note = 'data from 2 of 3 meters (HVAC Plant: communication lost)';
  // visible text (not only a tooltip), so a screen reader reads it with the total
  const notes = page.getByTestId('coverage-note').filter({ hasText: note });
  await expect(notes.first()).toBeVisible();
  const row = table.getByRole('row', { name: /Unmetered \/ loss/ });
  await expect(row).toContainText(note);
  await expect(row).toContainText('—');
  await expect(row).not.toContainText(/\d\s*kWh/);
});
