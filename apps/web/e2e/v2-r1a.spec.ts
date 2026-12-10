import AxeBuilder from '@axe-core/playwright';
import { freezeMockupClock } from './support/clock';
import { expect, test, type Page } from './support/test';

// R1a: Reports v2 (Energy Usage real, five Preview templates), Saved Reports, What's New. Fixture mode is the
// mockup's demo data at its frozen clock (21:16 PKT, Thu 3 Dec 2026).
test.use({ reducedMotion: 'reduce' });
const Q = 'fixture=mockup&ui=v2';

const kwh = (s: string) => Number(s.replace(/[^\d.]/g, ''));

async function open(page: Page, path: string, size = { width: 1366, height: 768 }) {
  await page.setViewportSize(size);
  await freezeMockupClock(page);
  await page.goto(`${path}?${Q}`);
}

async function clean(page: Page, what: string) {
  const res = await new AxeBuilder({ page }).include('#content').analyze();
  expect(
    res.violations.map(
      (v) => `${what} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`,
    ),
  ).toEqual([]);
}

const noHScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test('Energy Usage: generate, total equals /energy/nodes, save, open the saved run', async ({
  page,
}) => {
  await open(page, '/reports/energy-usage');
  await expect(page.getByRole('heading', { name: 'Energy Usage Report' })).toBeVisible();
  expect(await noHScroll(page)).toBe(true);
  await clean(page, 'parameters');

  await page.getByRole('button', { name: 'Generate report' }).click();
  const doc = page.getByRole('article', { name: 'Energy Usage Report' });
  await expect(doc).toBeVisible();
  await expect(doc).toContainText('Site total (Main Incomer)');
  await expect(doc).toContainText('04 Nov 2026 to 03 Dec 2026 (Pakistan Time)');
  await expect(doc).toContainText('Daily');
  const total = kwh(await doc.locator('.rep-kpi').first().locator('.rep-kv span').innerText());
  expect(total).toBeGreaterThan(0);

  // the same figure from the energy service for the same selection and period
  const node = await page.evaluate(async () => {
    const q = new URLSearchParams({
      from: '2026-11-04T00:00:00+05:00',
      to: '2026-12-04T00:00:00+05:00',
      grain: 'day',
      tagKey: 'e_act_del',
    });
    const r = await fetch(`/api/v1/energy/nodes?${q}`);
    const j = (await r.json()) as { nodes: { nodeId: string; total: number }[] };
    return j.nodes.find((n) => n.nodeId === 'site1')!.total;
  });
  expect(Math.abs(total - node)).toBeLessThan(1);
  await expect(doc.locator('tfoot')).toContainText(total.toLocaleString('en-US'));
  await expect(doc.locator('.rep-chart canvas')).toBeVisible();
  expect(await noHScroll(page)).toBe(true);
  await clean(page, 'report');

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Saved to Saved Reports' }),
  ).toBeVisible();

  await page.getByRole('link', { name: 'SAVED REPORTS' }).click();
  await expect(page).toHaveURL(/\/saved-reports/);
  const row = page.getByRole('row', { name: /Energy Usage - Last 30 Days/ });
  await expect(row).toBeVisible();
  await clean(page, 'saved list');
  await row.click();
  await expect(page).toHaveURL(/\/saved-reports\/[^/]+$/);
  const saved = page.getByRole('article', { name: 'Energy Usage Report' });
  await expect(saved).toBeVisible();
  await expect(page.getByText(/Saved by .* on /)).toBeVisible();
  expect(kwh(await saved.locator('.rep-kpi').first().locator('.rep-kv span').innerText())).toBe(
    total,
  );
  await page.getByRole('button', { name: 'Back to saved reports' }).click();
  await expect(page.getByRole('heading', { name: 'Saved Reports', level: 2 })).toBeVisible();
});

test('Save from the parameter card generates and saves, and Export CSV downloads', async ({
  page,
}) => {
  await open(page, '/reports/energy-usage');
  await page.getByLabel('Period preset').selectOption('last_7d');
  await page.getByRole('radio', { name: 'Hour' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('article', { name: 'Energy Usage Report' })).toBeVisible();
  await expect(
    page.getByRole('status').filter({ hasText: 'Saved to Saved Reports' }),
  ).toBeVisible();
  await expect(page.getByRole('article')).toContainText('Hourly');
  const dl = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  expect((await dl).suggestedFilename()).toMatch(/^energy-usage_2026-11-27_2026-12-04_hour\.csv$/);
});

test('an hourly rollup over more than 7 days falls back to daily', async ({ page }) => {
  await open(page, '/reports/energy-usage');
  await page.getByRole('radio', { name: 'Hour' }).click();
  await page.getByRole('button', { name: 'Generate report' }).click();
  await expect(page.getByRole('article')).toContainText('Daily');
  await expect(
    page.getByText('Hourly rollup is limited to 7 days, so this report uses Daily.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Back to parameters' }).click();
  await expect(page.getByText(/Hourly rollup is limited/)).toHaveCount(0);
});

test('a group and its meter are never counted twice: the meter shows "via parent"', async ({
  page,
}) => {
  await open(page, '/reports/energy-usage');
  const tree = page.getByRole('group', { name: 'Meter selection' });
  await tree.getByLabel('Area A').check();
  await expect(tree.locator('label', { hasText: 'Press Line 1' })).toContainText('via parent');
  await expect(tree.getByLabel('Press Line 1')).toBeDisabled();
  await expect(tree.locator('label', { hasText: /retired/ })).toHaveCount(1);
  await expect(tree.getByLabel(/Old Boiler Feed/)).toBeDisabled();
  await page.getByRole('button', { name: 'Generate report' }).click();
  const doc = page.getByRole('article', { name: 'Energy Usage Report' });
  await expect(doc).toContainText('Area A');
  const total = kwh(await doc.locator('.rep-kpi').first().locator('.rep-kv span').innerText());
  const node = await page.evaluate(async () => {
    const q = new URLSearchParams({
      from: '2026-11-04T00:00:00+05:00',
      to: '2026-12-04T00:00:00+05:00',
      grain: 'day',
      tagKey: 'e_act_del',
    });
    const j = (await (await fetch(`/api/v1/energy/nodes?${q}`)).json()) as {
      nodes: { nodeId: string; total: number }[];
    };
    return j.nodes.find((n) => n.nodeId === 'area-a')!.total;
  });
  expect(Math.abs(total - node)).toBeLessThan(1);
});

test('Preview templates carry the badge, generate a report from the server and save it to Saved Reports', async ({
  page,
}) => {
  await open(page, '/reports/demand-mdi');
  await expect(page.getByRole('heading', { name: 'Demand / MDI Report' })).toBeVisible();
  await expect(page.locator('.gadget .g-badge')).toHaveText('Preview');
  await page.getByRole('button', { name: 'Generate report' }).click();
  const doc = page.getByRole('article', { name: 'Demand / MDI Report' });
  await expect(doc.locator('.g-badge')).toHaveText('Preview');
  await expect(doc.locator('.rep-chart canvas')).toBeVisible();
  await clean(page, 'preview report');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('link', { name: 'SAVED REPORTS' }).click();
  const row = page.getByRole('row', { name: /Demand \/ MDI - Last 30 Days/ });
  await expect(row.locator('.g-badge')).toHaveText('Preview');
  await row.click();
  await expect(page.getByRole('article', { name: 'Demand / MDI Report' })).toBeVisible();
});

test('Saved Reports lists the four runs of the mockup; Preview runs reopen', async ({ page }) => {
  await open(page, '/saved-reports');
  const rows = page.getByRole('table', { name: 'Saved reports' }).locator('tbody tr');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText('Energy Usage - 01 Dec 2026');
  await expect(rows.nth(0)).toContainText('01 Dec 2026');
  await expect(rows.nth(2)).toContainText('Demand / MDI');
  await expect(rows.nth(2).locator('.g-badge')).toHaveText('Preview');
  await expect(rows.nth(3)).toContainText('23 Nov 2026 to 29 Nov 2026');
  await rows.nth(0).click();
  const doc = page.getByRole('article', { name: 'Energy Usage Report' });
  await expect(doc).toContainText('Hourly');
  await expect(doc.locator('tbody tr')).toHaveCount(24);
  await expect(page.getByText('Saved by Ayesha Khan on 02 Dec 2026 08:15')).toBeVisible();
  await page.goto(`/saved-reports/run-004?${Q}`);
  await expect(page.getByRole('article', { name: 'Alarm Summary Report' })).toBeVisible();
  await page.goto(`/saved-reports/nope?${Q}`);
  await expect(page.getByText('Saved report not found.')).toBeVisible();
});

test("What's New: release notes from the build, quick links, one release", async ({ page }) => {
  await open(page, '/whats-new');
  await expect(page.getByRole('heading', { name: 'Release notes' })).toBeVisible();
  const rel = page.locator('.wn-rel');
  await expect(rel).toHaveCount(3);
  await expect(rel.nth(0).locator('.wn-ver')).toHaveText('v0.3');
  await expect(rel.nth(0)).toContainText('Dashboards and navigation redesign');
  await expect(rel.nth(0).locator('.wn-date')).toHaveText('03 Dec 2026');
  expect(await noHScroll(page)).toBe(true);
  await clean(page, "what's new");
  await page.goto(`/whats-new/r-0-2?${Q}`);
  await expect(page.getByRole('heading', { name: 'v0.2 release notes' })).toBeVisible();
  await expect(page.locator('.wn-rel')).toHaveCount(1);
  await page.getByRole('link', { name: 'All releases' }).click();
  await expect(page.locator('.wn-rel')).toHaveCount(3);
  await page.getByRole('link', { name: 'Reports', exact: true }).first().click();
  await expect(page).toHaveURL(/\/reports\/energy-usage/);
});

test("phone width: parameters, report, saved reports and what's new have no axe violations", async ({
  page,
}) => {
  const size = { width: 390, height: 844 };
  await open(page, '/reports/energy-usage', size);
  await expect(page.getByRole('heading', { name: 'Energy Usage Report' })).toBeVisible();
  await clean(page, 'phone parameters');
  await page.getByRole('button', { name: 'Generate report' }).click();
  await expect(page.getByRole('article', { name: 'Energy Usage Report' })).toBeVisible();
  await clean(page, 'phone report');
  await open(page, '/saved-reports', size);
  await expect(page.getByRole('table', { name: 'Saved reports' })).toBeVisible();
  await clean(page, 'phone saved');
  await open(page, '/whats-new', size);
  await expect(page.locator('.wn-rel').first()).toBeVisible();
  await clean(page, "phone what's new");
});

test('every page has exactly one h1', async ({ page }) => {
  for (const [path, name] of [
    ['/reports/demand-mdi', 'Demand / MDI'],
    ['/saved-reports', 'Saved Reports'],
    ['/whats-new', "What's New"],
  ] as const) {
    await open(page, path);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  }
  await open(page, '/reports/energy-usage');
  await page.getByRole('button', { name: 'Generate report' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Energy Usage Report');
});
