import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './support/test';
import { freezeMockupClock } from './support/clock';
import { settle } from './support/watch';

/**
 * Group (b) setup pages in the v2 setup frame (X4.5a): Hierarchy, Site settings, Users and My account. Each has
 * no legacy sub-navigation, shows the v2 setup breadcrumb, keeps its h1, passes axe at the two reference sizes
 * and never scrolls the page sideways. Hierarchy, Site settings and My account also run as an engineer and a
 * viewer, so the read-only states are axe-checked; Users and Security need an administrator. Alarm rules is
 * still the legacy-frame stub until X4.5b, so it keeps the old checks (inside the v2 shell, h1, axe, no
 * sideways scroll). Security here only checks the role gate; B4.3b fills the page.
 */
test.use({ ui: 'v2' });

type Role = 'admin' | 'engineer' | 'viewer';
const PAGES: [path: string, heading: string, crumb: string, roles: Role[]][] = [
  ['/setup/hierarchy', 'Hierarchy', 'Hierarchy', ['admin', 'engineer', 'viewer']],
  ['/setup/settings', 'Site settings', 'Site settings', ['admin', 'engineer', 'viewer']],
  ['/setup/users', 'Users', 'Users', ['admin']],
  ['/account', 'My account', 'My account', ['admin', 'engineer', 'viewer']],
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
  // The frame's own page area must not hide a sideways scroll either.
  const inner = await page.evaluate(() => {
    const el = document.querySelector('.su-frame .rep-page');
    return el ? el.scrollWidth - el.clientWidth : 0;
  });
  expect(inner, `${what} .su-frame .rep-page scrollWidth - clientWidth (px)`).toBeLessThanOrEqual(
    0,
  );
  const res = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(
    res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
  ).toEqual([]);
}

async function open(page: Page, path: string, size: (typeof SIZES)[number], role: Role = 'admin') {
  await freezeMockupClock(page);
  await page.setViewportSize(size);
  await page.goto(`${path}?mockRole=${role}`);
  await settle(page);
}

for (const [path, heading, crumb, roles] of PAGES) {
  for (const role of roles) {
    for (const size of SIZES) {
      test(`${path} as ${role} in the v2 setup frame at ${size.width}x${size.height}`, async ({
        page,
      }) => {
        await open(page, path, size, role);
        await expect(page.locator('.ems-v2')).toBeVisible();
        await expect(page.locator('#topbar')).toBeVisible();
        await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
        // No legacy sub-navigation; the v2 breadcrumb instead.
        await expect(page.getByRole('navigation', { name: 'Setup', exact: true })).toHaveCount(0);
        const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
        await expect(crumbs).toBeVisible();
        await expect(crumbs.locator('[aria-current="page"]')).toHaveText(crumb);
        await expectClean(page, `${path} (${role})`);
      });
    }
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

test('/setup/security is open to administrators and closed to others', async ({ page }) => {
  await freezeMockupClock(page);
  await page.goto('/setup/security?mockRole=admin');
  await settle(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Security' })).toBeVisible();
  await page.goto('/setup/security?mockRole=engineer');
  await expect(
    page.getByRole('heading', { name: 'You do not have access to this page' }),
  ).toBeVisible();
});
