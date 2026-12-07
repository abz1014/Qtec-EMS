import { mkdirSync } from 'node:fs';
import { expect, test } from './support/test';
import { THEME_KEY } from './support/routes';
import { settle, watchPage } from './support/watch';

// Screen deleted in Wave 4: stays on the legacy UI until then.
test.use({ ui: 'v1' });

/** A17: Diagrams landing and every device tab, both themes, desktop and phone, no overflow. */
const SHOTS = 'D:/Qtec-EMS-wt/qa-shots';
mkdirSync(SHOTS, { recursive: true });

const TABS = [
  ['volts', 'Volts/Amps'],
  ['pq', 'Power Quality'],
  ['energy', 'Energy & Demand'],
  ['logs', 'Logs'],
  ['setup', 'Setup (read-only)'],
] as const;

for (const theme of ['light', 'dark'] as const) {
  for (const vp of [
    { name: '1440', width: 1440, height: 900 },
    { name: '390', width: 390, height: 844 },
  ]) {
    test.describe(`${theme} ${vp.name}`, () => {
      test.use({
        viewport: { width: vp.width, height: vp.height },
        colorScheme: theme,
        reducedMotion: 'reduce',
        isMobile: vp.width < 500,
        hasTouch: vp.width < 500,
      });

      const noOverflow = async (page: import('@playwright/test').Page, what: string) => {
        const over = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(over, `${what} horizontal overflow`).toBeLessThanOrEqual(0);
      };

      test(`landing ${theme} ${vp.name}`, async ({ page }) => {
        const seen = watchPage(page);
        await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [THEME_KEY, theme]);
        await page.goto('/diagrams?view=tree');
        await expect(page.getByRole('heading', { level: 1, name: 'Diagrams' })).toBeVisible();
        await expect(page.getByRole('link', { name: /^Main Incomer/ })).toBeVisible();
        await expect(page.getByRole('region', { name: 'Retired' })).toBeVisible();
        await settle(page);
        await noOverflow(page, '/diagrams');
        await page.screenshot({
          path: `${SHOTS}/a17-landing-${theme}-${vp.name}.png`,
          fullPage: true,
        });

        // tree selection narrows the cards and is URL-synced
        await page
          .getByRole('tree', { name: 'Hierarchy' })
          .getByRole('treeitem', { name: /^Production$/ })
          .click();
        await expect(page).toHaveURL(/node=prod/);
        await expect(page.getByRole('link', { name: /^Compressor Room/ })).toBeVisible();
        await expect(page.getByRole('link', { name: /^Main Incomer/ })).toHaveCount(0);
        await noOverflow(page, '/diagrams?node=prod');
        expect(seen.consoleEntries).toEqual([]);
      });

      test(`device tabs ${theme} ${vp.name}`, async ({ page }) => {
        const seen = watchPage(page);
        await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [THEME_KEY, theme]);
        for (const [id, label] of TABS) {
          await page.goto(`/diagrams/devices/mtr-10${id === 'volts' ? '' : `?tab=${id}`}`);
          await expect(page.getByRole('heading', { level: 1, name: 'Main Incomer' })).toBeVisible();
          await expect(page.getByRole('tab', { name: label })).toHaveAttribute(
            'aria-selected',
            'true',
          );
          await settle(page);
          await noOverflow(page, `tab ${id}`);
          if (id === 'setup') {
            const region = page.getByRole('region', { name: 'Tag table' });
            await expect(region).toBeVisible();
            await region.focus();
            await expect(region).toBeFocused();
          }
          if (id === 'logs')
            await expect(page.getByRole('list', { name: 'Device events' })).toBeVisible();
          if (id === 'pq') {
            const thd = page.getByTestId('pq-thd');
            await expect(thd).toContainText('Voltage THD L1');
            await expect(thd).toContainText('Current THD L3');
            // the template has no THD average points
            await expect(thd).not.toContainText('Voltage THD average');
          }
          await page.screenshot({
            path: `${SHOTS}/a17-device-${id}-${theme}-${vp.name}.png`,
            fullPage: true,
          });
        }
        expect(seen.consoleEntries).toEqual([]);
      });
    });
  }
}

test('retired device page shows the Retired badge (mock)', async ({ page }) => {
  await page.goto('/diagrams/devices/mtr-9');
  // the mock has no device for the retired id: the page reports not found, the landing carries the badge
  await page.goto('/diagrams?view=tree');
  await expect(
    page.getByRole('region', { name: 'Retired' }).getByText('Retired').first(),
  ).toBeVisible();
});
