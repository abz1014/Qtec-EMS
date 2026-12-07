import { expect, test } from './support/test';
import { settle, watchPage } from './support/watch';

// Screen deleted in Wave 4: stays on the legacy UI until then.
test.use({ ui: 'v1' });

/** Mock mode keeps library items in localStorage, so a reload proves the save path, not React state. */
test('save as -> edit -> reload keeps the dashboard (engineer, shared)', async ({ page }) => {
  const seen = watchPage(page);
  await page.goto('/dashboards');
  await settle(page);

  await page.getByRole('button', { name: 'New dashboard' }).click();
  await page.getByRole('button', { name: 'Add gadget' }).click();
  const add = page.getByRole('dialog', { name: 'Add gadget' });
  await add.getByLabel('Title').fill('Plant energy');
  await add.getByRole('button', { name: 'Apply' }).click();
  await page.getByRole('button', { name: 'Save as…' }).click();
  const save = page.getByRole('dialog', { name: 'Save as…' });
  await save.getByLabel('Name').fill('Night shift');
  await save.getByRole('radio', { name: /Shared/ }).check();
  await save.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Night shift', level: 1 })).toBeVisible();

  // Edit: add a second gadget and save the new revision.
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('New gadget').selectOption('ranking');
  await page.getByRole('button', { name: 'Add gadget' }).click();
  await page
    .getByRole('dialog', { name: 'Add gadget' })
    .getByRole('button', { name: 'Apply' })
    .click();
  await expect(page.getByRole('list', { name: 'Gadgets' }).getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Gadgets' })).toHaveCount(0);

  await page.reload();
  await settle(page);
  const shared = page.getByRole('region', { name: 'Shared' });
  await shared.getByRole('button', { name: 'Night shift' }).click();
  await expect(page.getByRole('heading', { name: 'Night shift', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Gadgets' }).getByRole('listitem')).toHaveCount(2);
  expect(seen.consoleEntries).toEqual([]);
});

test('edit a gadget period, save, reload: the change persists; no raw tag keys in the form', async ({
  page,
}) => {
  const seen = watchPage(page);
  await page.goto('/dashboards');
  await settle(page);
  await page.getByRole('button', { name: 'New dashboard' }).click();
  await page.getByRole('button', { name: 'Add gadget' }).click();
  await page
    .getByRole('dialog', { name: 'Add gadget' })
    .getByRole('button', { name: 'Apply' })
    .click();
  await page.getByRole('button', { name: 'Save as…' }).click();
  const save = page.getByRole('dialog', { name: 'Save as…' });
  await save.getByLabel('Name').fill('Period test');
  await save.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Period test', level: 1 })).toBeVisible();

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page
    .getByRole('button', { name: /^Edit / })
    .first()
    .click();
  const form = page.getByRole('dialog', { name: 'Edit gadget' });
  // Measurement is a friendly dropdown, never a tag key.
  await expect(form.getByLabel('Measurement')).toHaveValue('p_total');
  await expect(form.getByLabel('Measurement').locator('option:checked')).toHaveText(
    'Active power total (kW)',
  );
  await expect(form).not.toContainText(/e_act_del|p_total/);
  // A comparison period locks Compare with a reason.
  await form.getByLabel('Period').selectOption('today_over_yesterday');
  await expect(form.getByLabel('Compare')).toBeDisabled();
  await expect(form).toContainText('already compares with the previous one');
  await form.getByLabel('Period').selectOption('last_7d');
  await expect(form.getByLabel('Compare')).toBeEnabled();
  await form.getByRole('button', { name: 'Apply' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Gadgets' })).toHaveCount(0);

  await page.reload();
  await settle(page);
  await page
    .getByRole('region', { name: 'My' })
    .getByRole('button', { name: 'Period test' })
    .click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page
    .getByRole('button', { name: /^Edit / })
    .first()
    .click();
  await expect(page.getByRole('dialog', { name: 'Edit gadget' }).getByLabel('Period')).toHaveValue(
    'last_7d',
  );
  expect(seen.consoleEntries).toEqual([]);
});

test('operator: Shared is disabled with a reason, My works', async ({ page }) => {
  const seen = watchPage(page);
  await page.goto('/dashboards?mockRole=operator');
  await settle(page);
  await page.getByRole('button', { name: 'New dashboard' }).click();
  await page.getByRole('button', { name: 'Save as…' }).click();
  const save = page.getByRole('dialog', { name: 'Save as…' });
  await expect(save.getByRole('radio', { name: /Shared/ })).toBeDisabled();
  await save.getByText(/Shared \(everyone/).hover();
  await expect(save.getByRole('tooltip')).toHaveText(/Only engineers and admins/);
  await save.getByLabel('Name').fill('Operator view');
  await save.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Operator view', level: 1 })).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'My' }).getByRole('button', { name: 'Operator view' }),
  ).toBeVisible();
  expect(seen.consoleEntries).toEqual([]);
});
