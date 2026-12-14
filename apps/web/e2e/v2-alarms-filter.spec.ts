import AxeBuilder from '@axe-core/playwright';
import { freezeMockupClock } from './support/clock';
import { gotoWithMockFault } from './support/mockFault';
import { expect, test, type Page } from './support/test';

/**
 * L5.1: `/alarms/active?source=<meter id>` opens the list with the Sources of More filters already applied (the
 * device page alarm pill links there). The default mock site: Old Chiller (mtr-9) is the retired meter, Main Incomer
 * (mtr-10) and Compressor Room (mtr-11) are live. Resolver rules: a retired meter picked alone is read on its own,
 * among several it is never counted, an ancestor and its descendant are never added together, an empty selection
 * is the whole site. The row-level proof of each rule is in sourceParam.test.ts and AlarmsPage.test.tsx.
 */
test.use({ ui: 'v2' });

const rows = (page: Page) => page.locator('.alarms-tbl tbody tr[data-id]');
const moreFilters = (page: Page) => page.getByRole('button', { name: 'More filters' });
const NONE = 'No alarms match the current filters.';

/** The "N selected" line of the Sources picker in More filters (a collapsed tree hides the items themselves). */
async function picked(page: Page): Promise<string> {
  await moreFilters(page).click();
  const dlg = page.getByRole('dialog', { name: 'More filters' });
  const text = (await dlg.locator('.q-picker-meta').innerText()).trim().split(/\r?\n/)[0]!;
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
  return text;
}

test.describe('frozen clock', () => {
  test.beforeEach(async ({ page }) => {
    await freezeMockupClock(page);
  });

  test('without a source More filters is not highlighted and nothing is picked', async ({
    page,
  }) => {
    await page.goto('/alarms/active');
    await expect(page.getByRole('heading', { level: 2, name: 'Active Alarms' })).toBeVisible();
    await expect(moreFilters(page)).not.toHaveClass(/pri/);
    expect(await picked(page)).toBe('None selected');
  });

  test('a meter id pre-applies that meter in the Sources of More filters', async ({ page }) => {
    await page.goto('/alarms/active?source=mtr-11');
    await expect(moreFilters(page)).toHaveClass(/pri/);
    expect(await picked(page)).toBe('1 selected');
  });

  test('Old Chiller (retired) picked alone is kept; with another meter it is picked but not counted', async ({
    page,
  }) => {
    await page.goto('/alarms/active?source=mtr-9');
    await expect(moreFilters(page)).toHaveClass(/pri/);
    expect(await picked(page)).toBe('1 selected');
    await expect(page.getByText(NONE)).toBeVisible();

    await page.goto('/alarms/active?source=mtr-9,mtr-11');
    await expect(moreFilters(page)).toHaveClass(/pri/);
    expect(await picked(page)).toBe('2 selected');
  });

  test('an unknown source matches nothing, never everything', async ({ page }) => {
    await page.goto('/alarms/active?source=does-not-exist');
    await expect(page.getByText(NONE)).toBeVisible();
    await expect(rows(page)).toHaveCount(0);
  });

  test('the pre-applied page has no axe violations', async ({ page }) => {
    await page.goto('/alarms/active?source=mtr-11');
    await expect(page.getByText(NONE)).toBeVisible();
    const r = await new AxeBuilder({ page }).analyze();
    expect(r.violations).toEqual([]);
  });
});

// The mock engine raises an alarm only after its delay has passed on the page clock: this test keeps the real clock.
// gotoWithMockFault waits until the fault is stored: the mock installs after `load`, so a bare goto could be aborted first.
test('a source keeps the alarms of that meter only, and a retired meter among several is not counted', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoWithMockFault(page, 'undervoltage', 'mtr-10');
  await page.goto('/alarms/active?source=mtr-9,mtr-10');
  await expect(rows(page).first()).toBeVisible({ timeout: 45_000 });
  await expect(rows(page).first()).toContainText('mtr-10');
  const all = await rows(page).count();

  await page.goto('/alarms/active?source=mtr-11');
  await expect(page.getByText(NONE)).toBeVisible({ timeout: 20_000 });

  await page.goto('/alarms/active');
  await expect(rows(page)).toHaveCount(all, { timeout: 20_000 });
});
