import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './support/test';
import { freezeMockupClock } from './support/clock';
import { settle } from './support/watch';

/**
 * Group (b) setup pages in the v2 setup frame (X4.5a, X4.5b): Hierarchy, Limits and targets, Alarm rules, Users and My account. Each has
 * no legacy sub-navigation, shows the v2 setup breadcrumb, keeps its h1, passes axe at the two reference sizes
 * and never scrolls the page sideways. Hierarchy, Limits and targets, Alarm rules and My account also run as an engineer and a
 * viewer, so the read-only states are axe-checked; Users and Security need an administrator (the Security page is covered in depth by v2-setup-security.spec.ts).
 */
test.use({ ui: 'v2' });

type Role = 'admin' | 'engineer' | 'viewer';
const PAGES: [path: string, heading: string, crumb: string, roles: Role[]][] = [
  ['/setup/hierarchy', 'Hierarchy', 'Hierarchy', ['admin', 'engineer', 'viewer']],
  ['/setup/settings', 'Limits and targets', 'Limits and targets', ['admin', 'engineer', 'viewer']],
  ['/setup/alarms', 'Alarm rules', 'Alarm rules', ['admin', 'engineer', 'viewer']],
  ['/setup/users', 'Users', 'Users', ['admin']],
  ['/setup/security', 'Security', 'Security', ['admin']],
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

test('hierarchy meter: the Max kW settings fit at 390x844, suggest the derived limit and save it on click', async ({
  page,
}) => {
  await open(page, '/setup/hierarchy', SIZES[1], 'engineer');
  await page
    .getByRole('tree', { name: 'Hierarchy' })
    .getByRole('treeitem', { name: /^Meter / })
    .first()
    .click();
  await expect(page.getByText('Max kW not set')).toBeVisible();
  await page.getByLabel('CT primary (A)').fill('800');
  await page.getByLabel('Line voltage, line to line (V)').fill('400');
  await page.getByRole('button', { name: 'Save Max kW settings' }).click();
  const use = page.getByRole('button', { name: 'Use 554.3 kW as Max kW' });
  await expect(use).toBeVisible();
  await expect(page.getByText('Max kW not set')).toBeVisible();
  await expectClean(page, 'hierarchy meter, not set');
  await use.click();
  await expect(page.getByText('Max kW not set')).toHaveCount(0);
  await expect(page.getByLabel('Max kW', { exact: true })).toBeFocused();
  await expect(page.getByLabel('Max kW', { exact: true })).toHaveValue('554.3');
});
