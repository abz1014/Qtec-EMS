import AxeBuilder from '@axe-core/playwright';
import { freezeMockupClock } from './support/clock';
import { expect, test, type Page } from './support/test';

// F-4: Setup > Utility connection (bill), redesign shell, mock API.
const PAGE = '/setup/utility-connection?ui=v2';
const SIZES = [
  [1366, 768],
  [768, 1024],
  [390, 844],
] as const;
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

async function clean(page: Page) {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over).toBeLessThanOrEqual(0);
  const res = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(
    res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
  ).toEqual([]);
}

const title = (page: Page) => page.getByRole('heading', { level: 1 });

test.beforeEach(async ({ page }) => {
  await freezeMockupClock(page);
});

for (const [width, height] of SIZES) {
  test(`one and two connections at ${width}px, by keyboard`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${PAGE}&mockRole=admin`);
    await expect(title(page)).toHaveText('Utility connection (bill)');
    await expect(page.getByText(/^This bill:/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Choose meters/ })).toHaveCount(0);
    await clean(page);

    // a bill date typed and saved without the mouse
    await page.getByRole('button', { name: 'Add bill date' }).press('Enter');
    await expect(page.getByLabel('Bill date (day the meter was read)')).toBeFocused();
    await page.getByLabel('Bill date (day the meter was read)').fill('2026-01-05');
    // Save turns from grey to green over a short transition; axe must see the finished colour
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCSS(
      'background-color',
      'rgb(55, 125, 63)',
    );
    await clean(page);
    await page.getByLabel('Bill date (day the meter was read)').press('Enter');
    await expect(page.getByRole('button', { name: 'Add bill date' })).toBeFocused();
    await expect(page.getByRole('list', { name: /^Bill dates/ })).toContainText('5 January 2026');

    await page.getByRole('button', { name: 'Add another utility connection' }).press('Enter');
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Second bill');
    await page.getByRole('textbox', { name: 'Name', exact: true }).press('Enter');
    await expect(page.getByRole('list', { name: 'Warnings' })).toBeVisible();
    await page.getByRole('button', { name: 'Choose meters for Second bill' }).press('Enter');
    await page.getByRole('checkbox').press('Space');
    await clean(page);
    await page.getByRole('button', { name: 'Save meters' }).press('Enter');
    await expect(page.getByRole('list', { name: 'Warnings' })).toHaveCount(0);
    await clean(page);
  });

  for (const role of ['viewer', 'engineer'] as const) {
    test(`${role} sees why it is read only at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto(`${PAGE}&mockRole=${role}`);
      await expect(page.getByRole('note')).toContainText(/administrators can change/);
      await expect(page.getByRole('button', { name: 'Add sanctioned load' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Add bill date' })).toHaveCount(
        role === 'engineer' ? 1 : 0,
      );
      await clean(page);
    });
  }
}

test('Setup home opens the page', async ({ page }) => {
  await page.goto('/setup?ui=v2');
  await page
    .getByRole('region', { name: 'More setup' })
    .getByRole('link', { name: /Utility connection/ })
    .click();
  await expect(title(page)).toHaveText('Utility connection (bill)');
});
