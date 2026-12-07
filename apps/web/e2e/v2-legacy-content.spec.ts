import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './support/test';
import { freezeMockupClock } from './support/clock';
import { settle } from './support/watch';

/**
 * Pages that have no v2 version and show their legacy content inside the new shell until Wave 4 (R13):
 * Setup > Hierarchy, Site settings, Alarm rules, Users, and My account. Each must sit inside the v2 shell, expose
 * its h1, pass axe at the two reference sizes and never scroll the page sideways.
 */
test.use({ ui: 'v2' });

const PAGES: [path: string, heading: string][] = [
  ['/setup/hierarchy', 'Hierarchy'],
  ['/setup/settings', 'Site settings'],
  ['/setup/alarms', 'Alarm rules'],
  ['/setup/users', 'Users'],
  ['/account', 'My account'],
];
const SIZES = [
  { width: 1366, height: 768 },
  { width: 390, height: 844 },
] as const;

for (const [path, heading] of PAGES) {
  for (const size of SIZES) {
    test(`${path} in the v2 shell at ${size.width}x${size.height}`, async ({ page }) => {
      await freezeMockupClock(page);
      await page.setViewportSize(size);
      // Users needs an admin; the others run as the default mock engineer.
      await page.goto(`${path}?mockRole=admin`);
      await settle(page);

      await expect(page.locator('.ems-v2')).toBeVisible();
      await expect(page.locator('#topbar')).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();

      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(over, `${path} horizontal page scroll (px)`).toBeLessThanOrEqual(0);

      const res = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
        .analyze();
      expect(
        res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
      ).toEqual([]);
    });
  }
}
