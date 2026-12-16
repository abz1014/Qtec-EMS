import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// L5.5: the v2 gadget edit form shows the settings each type really uses.
const SUMMARY = '/dashboards/plant-energy/summary?ui=v2';

test('two gadget types show different settings, and a type option changes the card', async ({
  page,
}) => {
  await page.goto(SUMMARY);
  await page.getByRole('button', { name: 'More actions for Plant Summary' }).click();
  await page.getByRole('menuitem', { name: 'Copy to My Dashboards' }).click();
  await expect(page).toHaveURL(/\/dashboards\/my\/[^/?]+/);
  await page.getByRole('button', { name: 'Gadget menu' }).first().click();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await expect(page).toHaveURL(/edit=1/);
  const list = page.getByLabel('New gadget');

  // Heat map: a View option and a Sources picker, no Measurement
  await list.selectOption('heatmap');
  await page.getByRole('button', { name: 'Add gadget' }).click();
  const dlg = page.getByRole('dialog', { name: 'Add gadget' });
  await expect(dlg.getByLabel('View')).toBeVisible();
  await expect(dlg.getByLabel('Group by')).toHaveCount(0);
  await expect(dlg.getByText('Sources', { exact: true })).toBeVisible();
  await expect(dlg.getByLabel('Measurement')).toHaveCount(0);
  await expect(dlg.getByText(/Energy or peak demand by hour and day/)).toBeVisible();
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual(
    [],
  );
  await dlg.getByRole('button', { name: 'Apply' }).click();
  await expect(dlg).toBeHidden();

  // Alarm summary: Group by and Show, no View, no Sources
  await list.selectOption('alarm_summary');
  await page.getByRole('button', { name: 'Add gadget' }).click();
  await expect(dlg.getByLabel('Group by')).toBeVisible();
  await expect(dlg.getByLabel('Show')).toBeVisible();
  await expect(dlg.getByLabel('View')).toHaveCount(0);
  await expect(dlg.getByText('Sources', { exact: true })).toHaveCount(0);
  await expect(dlg.getByLabel('Measurement')).toHaveCount(0);
  const card = () =>
    page
      .locator('.gadget')
      .filter({ has: page.locator('.g-title', { hasText: 'Alarm summary' }) })
      .last();
  await dlg.getByLabel('Show').selectOption('comm');
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual(
    [],
  );
  await dlg.getByRole('button', { name: 'Apply' }).click();
  await expect(dlg).toBeHidden();
  // the option changes what the card draws: the communication timeline, not the alarm counts
  await expect(card()).toContainText('communication-loss events');
  await expect(card()).not.toContainText('alarms active or unacknowledged');

  // reopen: the saved option is shown again
  await page.getByRole('button', { name: 'Edit Alarm summary' }).last().click();
  await expect(page.getByRole('dialog').getByLabel('Show')).toHaveValue('comm');
});

test('switching type does not move the Gadget type select, and Apply stays visible on a phone', async ({
  page,
}) => {
  await page.goto(SUMMARY);
  await page.getByRole('button', { name: 'More actions for Plant Summary' }).click();
  await page.getByRole('menuitem', { name: 'Copy to My Dashboards' }).click();
  await expect(page).toHaveURL(/\/dashboards\/my\/[^/?]+/);
  await page.getByRole('button', { name: 'Gadget menu' }).first().click();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await page.getByLabel('New gadget').selectOption('kpi');
  await page.getByRole('button', { name: 'Add gadget' }).click();
  const dlg = page.getByRole('dialog', { name: 'Add gadget' });
  const select = dlg.getByLabel('Gadget type');
  // the dialog opens on the desktop size, then the window is made phone sized
  for (const size of [null, { width: 390, height: 844 }]) {
    if (size) await page.setViewportSize(size);
    const top = (await select.boundingBox())!.y;
    for (const type of ['weather', 'quantity_trend', 'alarm_summary', 'kpi']) {
      await select.selectOption(type);
      expect(Math.abs((await select.boundingBox())!.y - top)).toBeLessThan(1);
      await expect(dlg.getByRole('button', { name: 'Apply' })).toBeInViewport();
    }
  }
});
