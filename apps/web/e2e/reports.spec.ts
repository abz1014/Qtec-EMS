import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from './support/test';
import { settle, watchPage } from './support/watch';

// Screen deleted in Wave 4: stays on the legacy UI until then.
test.use({ ui: 'v1' });

/**
 * The legacy Saved Reports screens (still here until Wave 4): a stored energy run cut on midnight days, as the removed
 * legacy report page saved it, keeps opening, printing and downloading. Screenshots and the PDF go to qa-shots/w6.
 */
const SHOTS = 'D:/Qtec-EMS-wt/qa-shots/w6';
mkdirSync(SHOTS, { recursive: true });
test.use({ reducedMotion: 'reduce' });

const NOW = new Date('2026-12-15T07:00:00Z'); // 12:00 PKT

const RUN_NAME = 'Energy usage, Last month (day)';
const SOURCES = ['Main Incomer', 'Production', 'Utilities'];
const DAYS = Array.from({ length: 30 }, (_, i) => String(i + 1).padStart(2, '0'));

/** November 2026 by day, from 00:00 to 00:00 site time: 100, 60 and 40 kWh a day. */
const CLASSIC_RUN = {
  schemaVersion: 1,
  template: 'energy_usage',
  siteId: 'site1',
  siteName: 'Demo Plant',
  tz: 'Asia/Karachi',
  generatedAt: '2026-12-01T09:00:00+05:00',
  generatedBy: 'Tester',
  period: {
    preset: 'last_month',
    label: 'Last month',
    from: '2026-11-01T00:00:00+05:00',
    to: '2026-12-01T00:00:00+05:00',
  },
  rollup: 'day',
  tagKey: 'e_act_del',
  unit: 'kWh',
  includeQuality: true,
  emissionFactorKgPerKwh: 0.45,
  sources: SOURCES.map((label, k) => ({
    id: `src-${k}`,
    label,
    mode: 'device',
    meterCount: 1,
    total: [3000, 1800, 1200][k],
    complete: true,
    partialBuckets: 0,
    gapBuckets: 0,
    resetBuckets: 0,
    missingBuckets: 0,
  })),
  buckets: DAYS.map((d) => ({
    ts: `2026-11-${d}T00:00:00+05:00`,
    values: [100, 60, 40],
    flags: 0,
  })),
  notes: [],
};

/** The classic run with `extra` more sources, so its tables are wide. */
function withSources(extra: number) {
  const names = Array.from({ length: extra }, (_, i) => `Feeder number ${i + 1}`);
  return {
    ...CLASSIC_RUN,
    sources: [
      ...CLASSIC_RUN.sources,
      ...names.map((label, i) => ({ ...CLASSIC_RUN.sources[2]!, id: `more-${i}`, label })),
    ],
    buckets: CLASSIC_RUN.buckets.map((b) => ({
      ...b,
      values: [...b.values, ...names.map(() => 40)],
    })),
  };
}

/** Stores the run in the mock library (it persists in localStorage) and returns its id. */
async function storeClassicRun(page: Page, extraSources = 0): Promise<string> {
  await page.clock.setFixedTime(NOW);
  await page.goto('/saved-reports');
  await settle(page);
  return page.evaluate(
    async ([name, doc]) => {
      const r = await fetch('/api/v1/library/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'report',
          scope: 'private',
          siteId: 'site1',
          name,
          folder: 'Energy usage',
          doc,
        }),
      });
      if (r.status !== 201) throw new Error(`save failed: ${r.status} ${await r.text()}`);
      return ((await r.json()) as { id: string }).id;
    },
    [RUN_NAME, withSources(extraSources)] as const,
  );
}

async function openClassicRun(page: Page, extraSources = 0) {
  await storeClassicRun(page, extraSources);
  await page.goto('/saved-reports');
  await settle(page);
  await page.getByRole('link', { name: RUN_NAME }).click();
  await expect(page.getByRole('article', { name: 'Energy usage report' })).toBeVisible();
}

test('a stored midnight-day run opens unchanged from Saved Reports, and downloads its CSV', async ({
  page,
}) => {
  const seen = watchPage(page);
  await openClassicRun(page);
  const report = page.getByRole('article', { name: 'Energy usage report' });
  await expect(report).toContainText('Asia/Karachi');
  await expect(report).toContainText('Last month: Sun 1 Nov 2026 to Mon 30 Nov 2026');
  await expect(page.getByRole('table', { name: 'Energy by period' }).getByRole('row')).toHaveCount(
    30 + 2,
  );
  await expect(
    report.getByRole('table', { name: 'Summary by source' }).getByRole('row', {
      name: /^Main Incomer/,
    }),
  ).toContainText('3,000');

  const dl = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download CSV' }).click();
  const file = await dl;
  expect(file.suggestedFilename()).toBe('energy-usage_2026-11-01_2026-12-01_day.csv');
  const csv = (
    await (await import('node:fs/promises')).readFile((await file.path())!, 'utf8')
  ).replace(/^\ufeff/, '');
  expect(csv).toContain('Time zone,Asia/Karachi');
  const totalRow = csv.split('\r\n').find((l) => l.startsWith('Total over the period'))!;
  expect(Number(totalRow.split(',')[1])).toBe(3000);
  expect(seen.consoleEntries).toEqual([]);
});

test('the same stored run opens in the redesign with its midnight days', async ({ page }) => {
  const id = await storeClassicRun(page);
  await page.goto(`/saved-reports/${id}?ui=v2`);
  const report = page.getByRole('article', { name: 'Energy Usage Report' });
  await expect(report).toContainText('01 Nov 2026 to 30 Nov 2026 (Pakistan Time)');
  await expect(report).not.toContainText('06:00');
  await expect(report).toContainText('Main Incomer, Production, Utilities');
  await expect(report.locator('tbody tr')).toHaveCount(30 + 3); // 30 days and the 3 sources
});

test('?ui=v1 opens the new report at both Reports addresses', async ({ page }) => {
  for (const path of ['/reports?ui=v1', '/reports/energy-usage?ui=v1']) {
    await page.goto(path);
    await expect(page.getByTestId('shell-v2')).toBeVisible();
    await expect(page).toHaveURL(/\/reports\/energy-usage/);
    await expect(page.getByRole('heading', { name: 'Energy Usage Report' })).toBeVisible();
  }
});

test('the legacy Reports menu link opens the new report', async ({ page }) => {
  await page.goto('/saved-reports');
  await settle(page);
  await expect(page.getByTestId('shell-v2')).toHaveCount(0);
  await page.getByRole('link', { name: 'Reports', exact: true }).first().click();
  await expect(page).toHaveURL(/\/reports\/energy-usage/);
  await expect(page.getByTestId('shell-v2')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Energy Usage Report' })).toBeVisible();
});

test('a report only the new look can draw says so on the old page and links to it', async ({
  page,
}) => {
  await page.clock.setFixedTime(NOW);
  await page.goto('/reports/demand-mdi');
  await page.getByRole('button', { name: 'Generate report' }).click();
  await expect(page.getByRole('article', { name: 'Demand / MDI Report' })).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Saved to Saved Reports.' }),
  ).toBeVisible();

  await page.goto('/saved-reports');
  await settle(page);
  await page.getByRole('link', { name: /^Demand \/ MDI/ }).click();
  await expect(page.getByText('saved by a newer version')).toHaveCount(0);
  await page.getByRole('link', { name: 'Open this report in the new look' }).click();
  await expect(page.getByTestId('shell-v2')).toBeVisible();
  await expect(page.getByRole('article', { name: 'Demand / MDI Report' })).toBeVisible();
});

test('a legacy run with many sources prints with no column cut off', async ({ page }) => {
  await openClassicRun(page, 12);
  // A4 landscape less the margins, in CSS pixels
  await page.setViewportSize({ width: 1047, height: 718 });
  await page.emulateMedia({ media: 'print' });
  const table = page.getByRole('table', { name: 'Energy by period' });
  await expect(table.getByRole('columnheader', { name: /Feeder number 12/ })).toBeVisible();
  const over = await page.evaluate(() => {
    const art = document.querySelector('article.q-rpt') as HTMLElement;
    const right = art.getBoundingClientRect().right;
    return [...art.querySelectorAll('table th, table td')].filter(
      (e) => e.getBoundingClientRect().right > right + 1,
    ).length;
  });
  expect(over).toBe(0);
});

test('prints on A4 without clipping, in light colours and ignores an old stored theme key', async ({
  browser,
}) => {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'en-GB',
    timezoneId: 'Asia/Karachi',
  });
  await ctx.addInitScript(() => sessionStorage.setItem('qtech-ui', 'v1')); // own context: the ui fixture does not apply
  await ctx.addInitScript(() => localStorage.setItem('qtech-theme', 'dark'));
  const page = await ctx.newPage();
  await openClassicRun(page);
  await page.emulateMedia({ media: 'print' });
  const m = await page.evaluate(() => {
    const body = getComputedStyle(document.body);
    const art = document.querySelector('article.q-rpt') as HTMLElement;
    const r = art.getBoundingClientRect();
    const wide = [...art.querySelectorAll('*')].filter(
      (e) => e.getBoundingClientRect().right > r.right + 1,
    ).length;
    return {
      bg: body.backgroundColor,
      ink: body.color,
      nav:
        document.querySelector('nav[aria-label="Main"]') === null
          ? 'gone'
          : getComputedStyle(document.querySelector('nav[aria-label="Main"]')!.parentElement!)
              .display,
      wide,
      docScrollW: document.documentElement.scrollWidth,
      docClientW: document.documentElement.clientWidth,
    };
  });
  expect(m.bg).toBe('rgb(255, 255, 255)');
  expect(m.nav).toBe('none');
  expect(m.wide).toBe(0);
  const pdf = await page.pdf({
    preferCSSPageSize: true,
    printBackground: true,
    path: `${SHOTS}/energy-usage.pdf`,
  });
  expect(pdf.byteLength).toBeGreaterThan(5000);
  const text = pdf.toString('latin1');
  const pages = (text.match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  expect(pages).toBeGreaterThanOrEqual(1);
  expect(text).toMatch(/\/MediaBox\s*\[\s*0\s+0\s+841\.9\d*\s+594\.9\d*\s*\]/); // A4 landscape in points
  await ctx.close();
});

for (const theme of ['light'] as const) {
  for (const vp of [
    { name: '1440', width: 1440, height: 900 },
    { name: '390', width: 390, height: 844 },
  ]) {
    test(`stored report and saved list render cleanly: ${theme}, ${vp.name} px`, async ({
      browser,
    }) => {
      const ctx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        locale: 'en-GB',
        timezoneId: 'Asia/Karachi',
        isMobile: vp.width < 500,
        hasTouch: vp.width < 500,
      });
      await ctx.addInitScript(() => sessionStorage.setItem('qtech-ui', 'v1')); // own context: the ui fixture does not apply
      await ctx.addInitScript((t) => localStorage.setItem('qtech-theme', t), theme);
      const page = await ctx.newPage();
      const seen = watchPage(page);
      await openClassicRun(page);
      await settle(page);
      // The page never scrolls sideways; wide tables scroll inside their own box.
      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(over).toBeLessThanOrEqual(0);
      const clipped = await page
        .locator('main#main')
        .evaluate((e) => e.scrollWidth - e.clientWidth);
      expect(clipped, 'main clips content sideways').toBeLessThanOrEqual(0);
      await page.screenshot({ path: `${SHOTS}/report-${theme}-${vp.name}.png`, fullPage: true });
      // inner scroll region (main) full height
      const main = page.locator('main#main');
      const h = await main.evaluate((e) => e.scrollHeight);
      await page.setViewportSize({ width: vp.width, height: Math.min(h + 200, 6000) });
      await page.screenshot({ path: `${SHOTS}/report-full-${theme}-${vp.name}.png` });
      await page.goto('/saved-reports');
      await settle(page);
      await expect(page.getByRole('table', { name: 'Saved reports' })).toBeVisible();
      await page.screenshot({ path: `${SHOTS}/saved-${theme}-${vp.name}.png`, fullPage: true });
      expect(seen.consoleEntries).toEqual([]);
      await ctx.close();
    });
  }
}
