import AxeBuilder from '@axe-core/playwright';
import { freezeMockupClock } from './support/clock';
import { expect, test, type Page } from './support/test';

// B5.6b: server files. Download menu on a generated report, the status line, and Recent files on Saved Reports.
// B5.6c: no Preview badge any more. The mock API makes a file ready on the second status poll (the clock is frozen).
test.use({ reducedMotion: 'reduce' });
const Q = 'fixture=mockup&ui=v2';
const SWITCH = 'qtech.mock.reports';
const OTHER = 'qtech.mock.reports.other';
const FILE = 'demand-mdi-2026-11-04';

async function open(page: Page, path: string, size = { width: 1366, height: 768 }, extra = '') {
  await page.setViewportSize(size);
  await freezeMockupClock(page);
  await page.goto(`${path}?${Q}${extra}`);
}

async function clean(page: Page, what: string) {
  const res = await new AxeBuilder({ page }).include('#content').analyze();
  expect(
    res.violations.map(
      (v) => `${what} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`,
    ),
  ).toEqual([]);
}

async function generate(page: Page) {
  await page.getByRole('button', { name: 'Generate report' }).click();
  await expect(page.getByRole('article', { name: 'Demand / MDI Report' })).toBeVisible();
}

async function downloadAs(page: Page, item: string) {
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

test('a PDF download shows Preparing, then Ready with the file name, and saves that file', async ({
  page,
}) => {
  await open(page, '/reports/demand-mdi');
  await generate(page);
  const menu = page.getByRole('button', { name: 'Download', exact: true });
  await menu.click();
  await expect(page.getByRole('menuitem')).toHaveText(['PDF (A4)', 'Excel (.xlsx)', 'CSV']);
  const saved = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'PDF (A4)' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Preparing PDF…' })).toBeVisible();
  expect((await saved).suggestedFilename()).toBe(`${FILE}.pdf`);
  await expect(page.getByRole('status').filter({ hasText: `Ready: ${FILE}.pdf` })).toBeVisible();

  await page.getByRole('link', { name: 'SAVED REPORTS' }).click();
  const files = page.getByRole('table', { name: 'Recent files' });
  await expect(files).toBeVisible();
  await expect(files.locator('tbody tr')).toHaveCount(1);
  await expect(files).toContainText(`${FILE}.pdf`);
  await expect(files).toContainText('Ready');
  await expect(page.getByText('Files are kept for 90 days.')).toBeVisible();
  const again = page.waitForEvent('download');
  await page.getByRole('button', { name: `Download ${FILE}.pdf` }).click();
  expect((await again).suggestedFilename()).toBe(`${FILE}.pdf`);
  await clean(page, 'recent files 1366');
});

test('Recent files is axe-clean on a narrow screen', async ({ page }) => {
  await open(page, '/reports/demand-mdi', { width: 390, height: 844 });
  await generate(page);
  await downloadAs(page, 'Excel (.xlsx)');
  await expect(page.getByRole('status').filter({ hasText: `Ready: ${FILE}.xlsx` })).toBeVisible();
  await page.getByRole('link', { name: 'SAVED REPORTS' }).click();
  await expect(page.getByRole('table', { name: 'Recent files' })).toBeVisible();
  await clean(page, 'recent files 390');
  // each file is a block: Download is in the viewport and the card does not scroll sideways
  const dl = page.getByRole('button', { name: `Download ${FILE}.xlsx` });
  await dl.scrollIntoViewIfNeeded();
  await expect(dl).toBeInViewport({ ratio: 0.95 });
  const wrap = page.getByRole('group', { name: 'Recent files, scrollable' });
  expect(await wrap.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
});

test('a failed file shows its error in the status line and in Recent files', async ({ page }) => {
  await open(page, '/reports/demand-mdi');
  await generate(page);
  await page.evaluate((k) => localStorage.setItem(k, 'runfail'), SWITCH);
  await downloadAs(page, 'CSV');
  await expect(
    page.getByRole('status').filter({ hasText: 'The report file could not be made.' }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'SAVED REPORTS' }).click();
  const files = page.getByRole('table', { name: 'Recent files' });
  await expect(files).toContainText('Failed: The report file could not be made.');
  await expect(page.getByRole('button', { name: /^Download demand-mdi/ })).toHaveCount(0);
});

// B-4: the server now makes PDF and XLSX for every template, so each template's Download menu works in all three.
for (const slug of [
  'energy-usage',
  'demand-mdi',
  'power-factor',
  'data-health',
  'alarm-summary',
  'co2',
]) {
  test(`${slug}: the Download menu offers PDF, Excel and CSV and each one saves a file`, async ({
    page,
  }) => {
    await open(page, `/reports/${slug}`);
    await page.getByRole('button', { name: 'Generate report' }).click();
    await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeVisible();
    for (const [item, ext] of [
      ['PDF (A4)', 'pdf'],
      ['Excel (.xlsx)', 'xlsx'],
      ['CSV', 'csv'],
    ] as const) {
      const saved = page.waitForEvent('download');
      await downloadAs(page, item);
      expect((await saved).suggestedFilename()).toMatch(new RegExp(`^${slug}-.*\\.${ext}$`));
    }
  });
}

test('with only CSV on the server the menu shows only CSV', async ({ page }) => {
  await page.addInitScript(([k]) => localStorage.setItem(k!, 'csvonly'), [SWITCH]);
  await open(page, '/reports/demand-mdi');
  await generate(page);
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['CSV']);
});

test('with no run the Recent files card is not on the page', async ({ page }) => {
  await open(page, '/saved-reports');
  await expect(page.getByRole('table', { name: 'Saved reports' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recent files' })).toHaveCount(0);
  await expect(page.getByRole('table', { name: 'Recent files' })).toHaveCount(0);
});

test("a viewer sees and downloads only their own file; an engineer also sees another user's", async ({
  page,
}) => {
  await page.addInitScript(([k]) => localStorage.setItem(k!, '1'), [OTHER]);
  // someone else's run exists, the viewer has none: no card
  await open(page, '/saved-reports', undefined, '&mockRole=viewer');
  await expect(page.getByRole('table', { name: 'Saved reports' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Recent files' })).toHaveCount(0);
  await page.goto(`/reports/demand-mdi?${Q}`);
  await generate(page);
  const saved = page.waitForEvent('download');
  await downloadAs(page, 'PDF (A4)');
  expect((await saved).suggestedFilename()).toBe(`${FILE}.pdf`);
  await expect(page.getByRole('status').filter({ hasText: 'Ready:' })).toBeVisible();
  await page.getByRole('link', { name: 'SAVED REPORTS' }).click();
  const files = page.getByRole('table', { name: 'Recent files' });
  await expect(files.locator('tbody tr')).toHaveCount(1);
  await expect(files).not.toContainText('Someone Else');

  const engineer = await page.context().newPage();
  await engineer.addInitScript(([k]) => localStorage.setItem(k!, '1'), [OTHER]);
  await open(engineer, '/saved-reports', undefined, '&mockRole=engineer');
  await expect(engineer.getByRole('table', { name: 'Recent files' })).toContainText('Someone Else');
});

test('no template or saved run carries the Preview badge', async ({ page }) => {
  await open(page, '/reports/demand-mdi');
  await expect(page.locator('.g-badge')).toHaveCount(0);
  await page.goto(`/saved-reports?${Q}`);
  await expect(page.getByRole('table', { name: 'Saved reports' })).toBeVisible();
  await expect(page.locator('.g-badge')).toHaveCount(0);
});

test('a reopened saved server run has no Download button; CSV and Print stay', async ({ page }) => {
  await open(page, '/reports/demand-mdi');
  await generate(page);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Saved to Saved Reports.' }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'SAVED REPORTS' }).click();
  await page.getByRole('row', { name: /Demand \/ MDI - Last 30 Days/ }).click();
  await expect(page.getByRole('article', { name: 'Demand / MDI Report' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Export CSV' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Print' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toHaveCount(0);
});

test('the Files are kept note follows the report retention saved on the Security page (mock)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await freezeMockupClock(page);
  await page.goto(`/setup/security?mockRole=admin&${Q}`);
  await page.getByLabel('Keep report files (days)').fill('30');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Security settings saved.')).toBeVisible();
  await page.goto(`/reports/demand-mdi?${Q}`);
  await generate(page);
  await downloadAs(page, 'CSV');
  await page.getByRole('link', { name: 'SAVED REPORTS' }).click();
  await expect(page.getByRole('table', { name: 'Recent files' })).toBeVisible();
  await expect(page.getByText('Files are kept for 30 days.')).toBeVisible();
});
