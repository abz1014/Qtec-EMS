import { expect, test, type Page } from './support/test';
import { auditLayout } from './qa/layout-audit';
import { THEMES, THEME_KEY } from './support/routes';
import { settle, watchPage } from './support/watch';

// Screen deleted in Wave 4: stays on the legacy UI until then.
test.use({ ui: 'v1' });

const SHOTS = 'D:/Qtec-EMS-wt/qa-shots';

async function open(page: Page, query = '', theme: 'light' = 'light') {
  const seen = watchPage(page);
  await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [THEME_KEY, theme]);
  await page.goto(`/dashboards${query}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Plant Summary');
  await settle(page);
  return seen;
}

const gadget = (page: Page, title: string) => page.getByRole('article', { name: title });

test('Carbon gadget shows today and this month, or asks for the emission factor', async ({
  page,
}) => {
  const seen = await open(page);
  const carbon = gadget(page, 'Carbon');
  await expect(carbon).toContainText('kgCO₂e');
  await expect(carbon).toContainText('This month');
  await expect(carbon).toContainText('0.45 kgCO₂e/kWh');
  await carbon
    .getByRole('button', { name: /Maximize|Open/i })
    .first()
    .click();
  await expect(page.getByRole('dialog')).toContainText('Emission factor');
  expect(seen.consoleEntries).toEqual([]);
});

test('Carbon gadget without a factor shows the empty state, never 0', async ({ page }) => {
  await open(page, '?ef=off');
  const carbon = gadget(page, 'Carbon');
  await expect(carbon).toContainText('Set emission factor in Limits and targets');
  await expect(carbon.getByRole('link', { name: 'Open Limits and targets' })).toHaveAttribute(
    'href',
    '/setup/settings',
  );
});

test('Plant Summary shows every gadget from the user hierarchy, with MDI set', async ({ page }) => {
  const seen = await open(page);
  for (const t of [
    'Site load',
    'Energy today',
    'Peak demand vs MDI',
    'Power factor',
    'Meters online',
    'Carbon',
    'Energy balance',
    'Load profile',
    'Weekly compare',
    'Feeder ranking',
    'Hour by day',
    'Recent events',
  ])
    await expect(gadget(page, t)).toBeVisible();
  // the site root's total meter feeds the KPI; the note says so
  await expect(gadget(page, 'Site load')).toContainText('total meter');
  await expect(gadget(page, 'Peak demand vs MDI')).toContainText('Contract MDI');
  await expect(gadget(page, 'Peak demand vs MDI')).not.toContainText('MDI not configured');
  // ranking rows come from the hierarchy's direct children, whatever they are called
  await expect(gadget(page, 'Feeder ranking')).toContainText('Production');
  await expect(gadget(page, 'Feeder ranking')).toContainText('Utilities');
  await expect(gadget(page, 'Power factor')).toContainText(/0\.\d{3}/);
  await expect(page.getByRole('navigation', { name: 'Main' }).first()).toBeVisible();
  expect(seen.consoleEntries).toEqual([]);
});

test('MDI not configured is an explicit state, not a zero or a missing gauge', async ({ page }) => {
  await open(page, '?mdi=off');
  const g = gadget(page, 'Peak demand vs MDI');
  await expect(g).toContainText('MDI not configured');
  await expect(g).toContainText('Setup › Utility connection (bill)');
  await expect(g.getByRole('progressbar')).toHaveCount(0);
});

test('an empty hierarchy points engineers to Setup and falls back to listing meters', async ({
  page,
}) => {
  await open(page, '?hierarchy=empty');
  await expect(page.getByText('The site hierarchy has not been set up yet')).toBeVisible();
  await expect(page.getByText('Setup › Hierarchy').first()).toBeVisible();
  const meters = gadget(page, 'Meters');
  await expect(meters.getByRole('row', { name: /Main Incomer/ })).toBeVisible();
  await expect(gadget(page, 'Site load')).toHaveCount(0);
});

for (const theme of THEMES) {
  for (const vp of [
    { name: '1440', width: 1440, height: 900 },
    { name: '390', width: 390, height: 844 },
  ]) {
    test(`no overlap or overflow: ${theme} ${vp.name}`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      for (const [tag, query] of [
        ['', ''],
        ['-mdi-unset', '?mdi=off'],
        ['-empty', '?hierarchy=empty'],
      ] as const) {
        const seen = await open(page, query, theme);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        const issues = (await page.evaluate(auditLayout, 30)).filter((i) => i.severity === 'error');
        expect(issues, JSON.stringify(issues, null, 1)).toEqual([]);
        expect(seen.consoleEntries).toEqual([]);
        expect(seen.networkEntries).toEqual([]);
        await page.addStyleTag({
          content:
            'html,body,#root,#root>div{height:auto!important;min-height:0!important}main{overflow:visible!important;flex:none!important}',
        });
        await page.screenshot({
          path: `${SHOTS}/a16-plant-summary${tag}-${theme}-${vp.name}.png`,
          fullPage: true,
        });
      }
    });
  }
}
