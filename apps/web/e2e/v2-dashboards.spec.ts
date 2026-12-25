import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// Dashboards page in the redesign shell (?ui=v2): built-in read-only, copy, edit, maximize, open in Trends.
const SUMMARY = '/dashboards/plant-energy/summary?ui=v2';

test.describe('dashboards v2', () => {
  test('built-in dashboard: card Edit is disabled with the reason; no Private line', async ({
    page,
  }) => {
    await page.goto(SUMMARY);
    await expect(page.locator('.gadget').first()).toBeVisible();
    await expect(page.locator('.pl-private')).toHaveCount(0);
    await page.getByRole('button', { name: 'Gadget menu' }).first().click();
    const edit = page.getByRole('menuitem', {
      name: /^Edit \(Built-in dashboard: copy it to edit\)/,
    });
    await expect(edit).toBeDisabled();
  });

  test('copy -> edit -> save -> reload keeps the change', async ({ page }) => {
    await page.goto(SUMMARY);
    await page.getByRole('button', { name: 'More actions for Plant Summary' }).click();
    await page.getByRole('menuitem', { name: 'Copy to My Dashboards' }).click();
    await expect(page).toHaveURL(/\/dashboards\/my\/[^/?]+/);
    await expect(page.locator('.pl-private .pl-chip')).toHaveText('Private');
    const first = page.locator('.gadget .g-title').first();
    const original = (await first.textContent())!;

    await page.getByRole('button', { name: 'Gadget menu' }).first().click();
    await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    await expect(page).toHaveURL(/edit=1/);
    await page.getByRole('button', { name: `Edit ${original}` }).click();
    const title = page.getByLabel('Title');
    await title.fill('Renamed gadget');
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'unsaved changes' })).toBeVisible();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).not.toHaveURL(/edit=1/);
    await expect(page.locator('.gadget .g-title').first()).toHaveText('Renamed gadget');

    await page.reload();
    await expect(page.locator('.gadget .g-title').first()).toHaveText('Renamed gadget');
  });

  test('Add gadget offers the v2 types: Weather has no period picker, Total energy cost has one', async ({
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
    // the editor is loaded on demand, and evaluateAll does not wait for it
    await expect(list).toBeVisible();
    const values = await list
      .locator('option')
      .evaluateAll((os) => os.map((o) => o.getAttribute('value')));
    expect(values).toHaveLength(20);
    for (const held of ['pf_gauge', 'co2_trend', 'normalised_kpi'])
      expect(values).not.toContain(held);

    for (const [type, title, hasPeriod] of [
      ['weather', 'Weather', false],
      ['cost_total', 'Total energy cost', true],
      ['kpi', 'KPI tile', true],
    ] as const) {
      await list.selectOption(type);
      await page.getByRole('button', { name: 'Add gadget' }).click();
      const dlg = page.getByRole('dialog', { name: 'Add gadget' });
      await expect(dlg.getByLabel('Title')).toHaveValue(title);
      await expect(dlg.getByLabel('Period')).toHaveCount(hasPeriod ? 1 : 0);
      await dlg.getByRole('button', { name: 'Apply' }).click();
      await expect(dlg).toBeHidden();
      const card = page
        .locator('.gadget')
        .filter({ has: page.locator('.g-title', { hasText: title }) });
      await expect(card.first()).toBeVisible();
      await expect(card.first().getByRole('combobox', { name: 'Period' })).toHaveCount(
        hasPeriod ? 1 : 0,
      );
    }

    // the v2 grid sizes cards by cell: a new KPI tile takes the full row, Weather one column
    const width = async (title: string) =>
      (await page
        .locator('.ems-cell')
        .filter({ has: page.locator('.g-title', { hasText: title }) })
        .first()
        .boundingBox())!.width;
    const [kpi, weather] = [await width('KPI tile'), await width('Weather')];
    expect(kpi).toBeGreaterThan(weather * 2);

    // the copied Plant Summary fills its declared rows; a card added past them keeps the 250 px minimum
    await list.selectOption('ranking_by_day');
    await page.getByRole('button', { name: 'Add gadget' }).click();
    await page
      .getByRole('dialog', { name: 'Add gadget' })
      .getByRole('button', { name: 'Apply' })
      .click();
    const added = page
      .locator('.ems-cell')
      .filter({ has: page.locator('.g-title', { hasText: 'Meter energy ranking by day' }) })
      .first();
    await expect(added).toBeVisible();
    expect((await added.boundingBox())!.height).toBeGreaterThanOrEqual(250);
  });

  test('Maximize opens a dialog that traps focus and closes on Escape', async ({ page }) => {
    await page.goto(SUMMARY);
    const opener = page.getByRole('button', { name: 'Maximize' }).first();
    await opener.click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toBeVisible();
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab');
      expect(await dlg.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dlg).toBeHidden();
    await expect(opener).toBeFocused();
  });

  test('Open in Trends goes to the gadget trend', async ({ page }) => {
    await page.goto(SUMMARY);
    await page.getByRole('button', { name: 'Gadget menu' }).first().click();
    await page.getByRole('menuitem', { name: 'Open in Trends' }).click();
    await expect(page).toHaveURL(/\/trends\//);
  });

  test('page has no axe violations', async ({ page }) => {
    await page.goto(SUMMARY);
    await expect(page.locator('.gadget').first()).toBeVisible();
    const res = await new AxeBuilder({ page }).include('.ems-grid').analyze();
    expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  });
});
