import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './support/test';
import { freezeMockupClock } from './support/clock';
import { settle } from './support/watch';

/**
 * Group (b) setup pages in the v2 setup frame (X4.5a): Hierarchy, Site settings, Users and My account. Each has
 * no legacy sub-navigation, shows the v2 setup breadcrumb, keeps its h1, passes axe at the two reference sizes
 * and never scrolls the page sideways. Alarm rules is still the legacy-frame stub until X4.5b, so it keeps the
 * old checks (inside the v2 shell, h1, axe, no sideways scroll).
 */
test.use({ ui: 'v2' });

const PAGES: [path: string, heading: string, crumb: string][] = [
  ['/setup/hierarchy', 'Hierarchy', 'Hierarchy'],
  ['/setup/settings', 'Site settings', 'Site settings'],
  ['/setup/users', 'Users', 'Users'],
  ['/account', 'My account', 'My account'],
];
const SIZES = [
  { width: 1366, height: 768 },
  { width: 390, height: 844 },
] as const;

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

async function expectClean(page: Page, what: string) {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over, `${what} horizontal page scroll (px)`).toBeLessThanOrEqual(0);
  const res = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(
    res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
  ).toEqual([]);
}

async function open(page: Page, path: string, size: (typeof SIZES)[number]) {
  await freezeMockupClock(page);
  await page.setViewportSize(size);
  // Users needs an admin; the others run as the default mock engineer.
  await page.goto(`${path}?mockRole=admin`);
  await settle(page);
}

for (const [path, heading, crumb] of PAGES) {
  for (const size of SIZES) {
    test(`${path} in the v2 setup frame at ${size.width}x${size.height}`, async ({ page }) => {
      await open(page, path, size);
      await expect(page.locator('.ems-v2')).toBeVisible();
      await expect(page.locator('#topbar')).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
      // No legacy sub-navigation; the v2 breadcrumb instead.
      await expect(page.getByRole('navigation', { name: 'Setup', exact: true })).toHaveCount(0);
      const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
      await expect(crumbs).toBeVisible();
      await expect(crumbs.locator('[aria-current="page"]')).toHaveText(crumb);
      await expectClean(page, path);
    });
  }
}

for (const size of SIZES) {
  test(`hierarchy with a supply and a transformer selected at ${size.width}x${size.height}`, async ({
    page,
  }) => {
    await open(page, '/setup/hierarchy', size);
    const tree = page.getByRole('tree', { name: 'Hierarchy' });
    for (const [name, rating] of [
      [/^Supply Utility Supply/, 'Rating (kV)'],
      [/^Transformer Transformer 1/, 'Rating (kVA)'],
    ] as const) {
      await tree.getByRole('treeitem', { name }).first().click();
      await expect(page.getByLabel(rating)).toBeVisible();
      await expectClean(page, `hierarchy ${String(name)}`);
    }
  });
}

for (const size of SIZES) {
  test(`/setup/alarms keeps the legacy frame inside the v2 shell at ${size.width}x${size.height}`, async ({
    page,
  }) => {
    await open(page, '/setup/alarms', size);
    await expect(page.locator('.ems-v2')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Alarm rules' })).toBeVisible();
    await expectClean(page, '/setup/alarms');
  });
}

test('/setup/security is a coming-soon page for administrators and closed to others', async ({
  page,
}) => {
  await freezeMockupClock(page);
  await page.goto('/setup/security?mockRole=admin');
  await settle(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Security' })).toBeVisible();
  await expect(page.getByText('Coming soon')).toBeVisible();
  await page.goto('/setup/security?mockRole=engineer');
  await expect(
    page.getByRole('heading', { name: 'You do not have access to this page' }),
  ).toBeVisible();
});
