import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '../support/test';
import { THEME_KEY, type Role } from '../support/routes';
import { seedQaLibrary } from '../support/qaLibrary';
import { settle } from '../support/watch';

/**
 * QA suite (@qa), opened overlays. page-quality.spec.ts only axe-checks a page as it first loads, so the dialogs and menus
 * that a page opens on demand were never checked. This spec opens them and runs the same axe pass (same rule tags, every
 * impact level counts) for the roles that can reach them:
 *   - the alarm "Save view" dialog (engineer; the viewer's button is disabled, so the page is checked with it disabled),
 *   - the trend builder "Save as" dialog (engineer; same for the viewer),
 *   - a library row's "More actions" menu (both roles; a viewer's menu is the one with disabled items and reasons).
 * Runs in the `qa` project, so it is part of `pnpm qa` and `pnpm qa:react`. QA_ROLES narrows the roles like the page spec.
 */
const ROLE_KEY = 'ems.mock.role';
const wanted = (process.env.QA_ROLES ?? '').split(',').filter(Boolean) as Role[];
const roles = (['engineer', 'viewer'] as const).filter((r) => !wanted.length || wanted.includes(r));

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

test.use({ ui: 'v2', reducedMotion: 'reduce' });

async function open(page: Page, role: Role, path: string, heading: string) {
  await page.addInitScript(
    ([tk, rk, role_]) => {
      localStorage.setItem(tk!, 'light');
      sessionStorage.setItem(rk!, role_!);
    },
    [THEME_KEY, ROLE_KEY, role],
  );
  await seedQaLibrary(page);
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText(heading);
  await settle(page);
}

async function expectAxeClean(page: Page) {
  const res = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const found = res.violations.flatMap((v) =>
    v.nodes.map((n) => `${v.impact}:${v.id} ${n.target.join(' ')}`),
  );
  expect(found, `${found.length} axe violation(s)`).toEqual([]);
}

for (const viewport of [
  { name: '1366x768', width: 1366, height: 768 },
  { name: '1440x900', width: 1440, height: 900 },
  { name: '390x844', width: 390, height: 844 },
]) {
  test.describe(`overlays ${viewport.name}`, () => {
    test.use({
      viewport: { width: viewport.width, height: viewport.height },
      isMobile: viewport.width < 500,
      hasTouch: viewport.width < 500,
    });

    for (const role of roles) {
      test(`@qa Save view dialog as ${role}`, async ({ page }) => {
        await open(page, role, '/alarms/active', 'Active');
        const save = page.getByRole('button', { name: 'Save view' });
        if (role === 'viewer') {
          await expect(save).toBeDisabled();
        } else {
          await save.click();
          await expect(page.getByRole('dialog', { name: 'Save view' })).toBeVisible();
        }
        await expectAxeClean(page);
      });

      test(`@qa Save as dialog (trends) as ${role}`, async ({ page }) => {
        await open(page, role, '/trends/new?n=m02&t=p_total&fixture=mockup', 'New trend');
        // phones show one panel at a time; the save button is on the chart panel
        const chartStep = page.getByRole('button', { name: '3 Chart' });
        if (await chartStep.isVisible()) await chartStep.click();
        const saveAs = page.getByRole('button', { name: 'Save as' });
        if (role === 'viewer') {
          await expect(saveAs).toBeDisabled();
        } else {
          await expect(saveAs).toBeEnabled();
          await saveAs.click();
          await expect(page.getByRole('textbox', { name: 'Trend name' })).toBeVisible();
        }
        await expectAxeClean(page);
      });

      test(`@qa library row More actions menu as ${role}`, async ({ page }) => {
        await open(page, role, '/dashboards/plant-energy/summary', 'Plant Summary');
        const kebab = page.getByRole('button', { name: 'More actions for Plant Summary' });
        // Narrow screens start with the library collapsed to its rail.
        const expand = page.getByRole('button', { name: 'Expand library panel' });
        if (await expand.isVisible()) await expand.click();
        await kebab.click();
        await expect(
          page.getByRole('menu', { name: 'More actions for Plant Summary' }),
        ).toBeVisible();
        await expectAxeClean(page);
      });
    }
  });
}
