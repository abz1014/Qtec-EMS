import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './support/test';
import { THEME_KEY, VIEWPORTS } from './support/routes';
import { settle, watchPage } from './support/watch';

const SHOTS = 'D:/Qtec-EMS-wt/qa-shots';

const tree = (page: Page) => page.getByRole('tree', { name: 'Hierarchy' });
const row = (page: Page, name: string) =>
  tree(page)
    .getByRole('treeitem')
    .filter({ has: page.locator('.q-hed-name', { hasText: new RegExp(`^${name}$`) }) });

test('engineer builds a small hierarchy in mock mode and saves it', async ({ page }) => {
  const seen = watchPage(page);
  await page.goto('/setup/hierarchy');
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText('Hierarchy');
  await expect(tree(page)).toBeVisible();
  await expect(page.getByText('Revision 1')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/a18-hierarchy-light-1440.png`, fullPage: true });

  // Add an area under the site, name it, add a feeder inside it, place the unassigned meter there.
  await page.getByRole('button', { name: 'Add area' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Packing hall');
  await page.getByRole('button', { name: 'Add feeder' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Line 1');
  await page.getByRole('button', { name: 'Place Workshop' }).click();
  await expect(row(page, 'Workshop')).toBeVisible();
  await expect(page.getByText('Unsaved changes')).toBeVisible();

  // Keyboard move: select the area, Alt+ArrowUp puts it before Utilities.
  await row(page, 'Packing hall').click();
  await tree(page).press('Alt+ArrowUp');
  await page.screenshot({ path: `${SHOTS}/a18-hierarchy-edited-light-1440.png`, fullPage: true });

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved as revision 2.')).toBeVisible();
  await expect(page.getByText('Revision 2', { exact: true })).toBeVisible();
  await expect(page.getByText('Unsaved changes')).toHaveCount(0);

  // The saved revision shows up in the history.
  await page.getByRole('button', { name: 'History' }).click();
  const dlg = page.getByRole('dialog', { name: 'Revision history' });
  await expect(dlg.getByText('Revision 2', { exact: true })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/a18-history-light-1440.png` });
  await dlg.getByRole('button', { name: 'Close' }).click();
  expect(seen.consoleEntries).toEqual([]);
});

test('engineer adds a supply and transformer with ratings and the values are kept', async ({
  page,
}) => {
  const seen = watchPage(page);
  await page.goto('/setup/hierarchy');
  await settle(page);
  // The demo tree already has a supply and transformer; a transformer cannot go inside the site.
  await expect(row(page, 'Utility Supply')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add transformer' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.getByRole('button', { name: 'Add supply' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Standby supply');
  await page.getByLabel('Rating (kV)').fill('33');
  // A supply takes only a transformer: no meter can be placed straight inside it.
  await expect(page.getByRole('button', { name: 'Add area' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await expect(page.getByRole('button', { name: /^Place / }).first()).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.getByRole('button', { name: 'Add transformer' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Standby TX');
  await page.getByLabel('Rating (kV)').fill('0.4');
  await page.getByLabel('Rating (kVA)').fill('1250');
  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved as revision 2.')).toBeVisible();

  // The mock lives in the page, so come back through the app rather than reloading.
  const nav = page.getByRole('navigation', { name: 'Setup' });
  await nav.getByRole('link', { name: 'Site settings' }).click();
  await nav.getByRole('link', { name: 'Hierarchy' }).click();
  await row(page, 'Standby TX').click();
  await expect(page.getByLabel('Rating (kV)')).toHaveValue('0.4');
  await expect(page.getByLabel('Rating (kVA)')).toHaveValue('1250');
  await row(page, 'Standby supply').click();
  await expect(page.getByLabel('Rating (kV)')).toHaveValue('33');
  expect(seen.consoleEntries).toEqual([]);
});

test('a second transformer, a bad rating that blocks Save, and the icon picker (390 px, axe)', async ({
  page,
}) => {
  const seen = watchPage(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/setup/hierarchy');
  await settle(page);
  const axeIds = async () =>
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => v.id);

  // supply selected, then a second transformer inside it
  await row(page, 'Utility Supply').click();
  await expect(page.getByLabel('Rating (kV)')).toBeVisible();
  expect(await axeIds()).toEqual([]);
  await page.getByRole('button', { name: 'Add transformer' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Transformer 2');
  await page.getByLabel('Rating (kVA)').fill('12x');
  await expect(page.getByText('Enter a number')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  expect(await axeIds()).toEqual([]); // transformer selected, bad rating shown
  await page.getByLabel('Rating (kVA)').fill('800');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).not.toHaveAttribute(
    'aria-disabled',
    'true',
  );

  // the icon picker previews each icon
  await row(page, 'Production').click();
  const group = page.getByRole('radiogroup', { name: 'Icon' });
  await expect(group.getByRole('radio')).toHaveCount(8);
  await group.getByRole('radio', { name: 'Fan' }).click();
  await expect(group.getByRole('radio', { name: 'Fan' })).toHaveAttribute('aria-checked', 'true');
  expect(await axeIds()).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(seen.consoleEntries).toEqual([]);
});

test('operator sees the hierarchy read-only with the reason', async ({ page }) => {
  const seen = watchPage(page);
  await page.goto('/setup/hierarchy?mockRole=operator');
  await settle(page);
  await expect(tree(page)).toBeVisible();
  await expect(
    page.getByRole('status').filter({ hasText: 'Engineers can change this' }),
  ).toBeVisible();
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toHaveAttribute('aria-disabled', 'true');
  await save.hover();
  await expect(
    page.getByRole('tooltip').filter({ hasText: 'Engineers can change this' }).first(),
  ).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/a18-hierarchy-operator-light-1440.png`, fullPage: true });
  await page.goto('/setup/settings');
  await settle(page);
  await expect(page.getByLabel('Contract maximum demand (kW)')).toHaveAttribute('readonly', '');
  await expect(page.getByText('Engineers can change this').first()).toBeVisible();
  expect(seen.consoleEntries).toEqual([]);
});

test('engineer changes the site settings', async ({ page }) => {
  await page.goto('/setup/settings');
  await settle(page);
  await page.getByLabel('Contract maximum demand (kW)').fill('1800');
  await page.getByLabel('Emission factor (kg CO2 per kWh)').fill('0.41');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
  // The mock lives in the page, so come back through the app rather than reloading.
  await page
    .getByRole('navigation', { name: 'Setup' })
    .getByRole('link', { name: 'Hierarchy' })
    .click();
  await page
    .getByRole('navigation', { name: 'Setup' })
    .getByRole('link', { name: 'Site settings' })
    .click();
  await expect(page.getByLabel('Contract maximum demand (kW)')).toHaveValue('1800');
  await page.screenshot({ path: `${SHOTS}/a18-settings-light-1440.png`, fullPage: true });
});

test('Setup nav links Hierarchy, Site settings, Users, Audit, Tariff and Weather', async ({
  page,
}) => {
  await page.goto('/setup?mockRole=admin');
  await settle(page);
  await expect(page).toHaveURL(/\/setup\/hierarchy$/);
  const sub = page.getByRole('navigation', { name: 'Setup' });
  await expect(sub.getByRole('link')).toHaveText([
    'Hierarchy',
    'Site settings',
    'Alarm rules',
    'Users',
    'Audit',
    'Tariff',
    'Weather',
  ]);
  await sub.getByRole('link', { name: 'Users' }).click();
  await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText('Users');
});

for (const theme of ['light', 'dark'] as const)
  for (const vp of VIEWPORTS) {
    test(`hierarchy and settings fit and pass axe: ${theme} ${vp.name}`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.addInitScript(([k, t]) => localStorage.setItem(k!, t!), [THEME_KEY, theme]);
      for (const path of ['/setup/hierarchy', '/setup/settings']) {
        await page.goto(path);
        await settle(page);
        await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `${path} horizontal overflow`).toBeLessThanOrEqual(0);
        const axe = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
          .analyze();
        expect(
          axe.violations.map(
            (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`,
          ),
        ).toEqual([]);
        const name = path.split('/').pop();
        if (theme === 'dark' || vp.width === 390)
          await page.screenshot({
            path: `${SHOTS}/a18-${name}-${theme}-${vp.width}.png`,
            fullPage: true,
          });
      }
    });
  }
