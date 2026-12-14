import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from './support/test';
import { settle, watchPage } from './support/watch';

// Screen deleted in Wave 4: stays on the legacy UI until then.
test.use({ ui: 'v1' });

/** W6: Energy usage report. Screenshots and the PDF go to qa-shots/w6. */
const SHOTS = 'D:/Qtec-EMS-wt/qa-shots/w6';
mkdirSync(SHOTS, { recursive: true });
test.use({ reducedMotion: 'reduce' });

const NOW = new Date('2026-12-15T07:00:00Z'); // 12:00 PKT; Last month = November 2026

const kwhOf = (text: string): number => {
  const m = /([\d,]+(?:\.\d+)?)\s*(kWh|MWh)?/.exec(text.replace(/\u00a0/g, ' '));
  if (!m) throw new Error(`no number in "${text}"`);
  return Number(m[1]!.replace(/,/g, '')) * (m[2] === 'MWh' ? 1000 : 1);
};

async function generate(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto('/reports');
  await settle(page);
  await page.getByRole('link', { name: /Energy usage/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Energy usage' })).toBeVisible();
  const tree = page.getByRole('tree', { name: 'Sources' });
  for (const n of ['Main Incomer', 'Production', 'Utilities'])
    await tree.getByRole('treeitem', { name: new RegExp(`^${n}`) }).click();
  await page.getByRole('radio', { name: 'Last month', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Day', exact: true })).toBeChecked();
  await page.getByRole('button', { name: 'Generate report' }).click();
  await expect(page.getByRole('article', { name: 'Energy usage report' })).toBeVisible();
}

test('generate Last month by day, totals match the Energy page, CSV, save, reopen', async ({
  page,
}, info) => {
  const seen = watchPage(page);
  await generate(page);
  const report = page.getByRole('article', { name: 'Energy usage report' });
  await expect(report).toContainText('Asia/Karachi');
  await expect(report).toContainText('Last month');
  await expect(report).toContainText('Sun 1 Nov 2026 to Mon 30 Nov 2026');
  await expect(page.getByRole('table', { name: 'Energy by period' }).getByRole('row')).toHaveCount(
    30 + 2,
  );
  await page.screenshot({ path: `${SHOTS}/report-${info.project.name}.png`, fullPage: true });

  const reportTotal = kwhOf(
    await report
      .getByRole('table', { name: 'Summary by source' })
      .getByRole('row', { name: /^Main Incomer/ })
      .getByRole('cell')
      .nth(1)
      .innerText(),
  );
  expect(reportTotal).toBeGreaterThan(0);
  // the demo emission factor (0.45) is set, so the summary has a carbon column equal to energy x factor
  const carbon = kwhOf(
    await report
      .getByRole('table', { name: 'Summary by source' })
      .getByRole('row', { name: /^Main Incomer/ })
      .getByRole('cell')
      .nth(2)
      .innerText(),
  );
  expect(Math.abs(carbon - reportTotal * 0.45) / (reportTotal * 0.45)).toBeLessThan(0.01);

  // CSV: same totals as the table.
  const dl = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download CSV' }).click();
  const file = await dl;
  expect(file.suggestedFilename()).toBe('energy-usage_2026-11-01_2026-12-01_day.csv');
  const csv = (
    await (await import('node:fs/promises')).readFile((await file.path())!, 'utf8')
  ).replace(/^\ufeff/, '');
  expect(csv).toContain('Time zone,Asia/Karachi');
  const totalRow = csv.split('\r\n').find((l) => l.startsWith('Total over the period'))!;
  expect(Math.abs(Number(totalRow.split(',')[1]) - reportTotal)).toBeLessThan(0.06);

  // The Energy page (the same service) for the same dates.
  await page.goto('/trends/energy?preset=custom&from=2026-11-01&to=2026-11-30');
  const row = page.getByRole('row', { name: /Main Incomer \(total meter\)/ });
  await expect(row).toContainText('Wh');
  const energyPage = kwhOf(await row.innerText());
  expect(Math.abs(energyPage - reportTotal) / reportTotal).toBeLessThan(0.006);

  // Saved Reports lists the run and reopens it.
  await page.goto('/saved-reports');
  await settle(page);
  const link = page.getByRole('link', { name: /Energy usage, Last month \(day\)/ });
  await expect(link).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/saved-${info.project.name}.png`, fullPage: true });
  await link.click();
  await expect(page.getByRole('article', { name: 'Energy usage report' })).toContainText(
    'Last month',
  );
  expect(seen.consoleEntries).toEqual([]);
});

test('landing lists templates; Generate explains why it is off until a source is picked', async ({
  page,
}) => {
  await page.goto('/reports');
  await settle(page);
  await expect(page.getByRole('list', { name: 'Report templates' })).toBeVisible();
  await page.getByRole('link', { name: /Energy usage/ }).click();
  const btn = page.getByRole('button', { name: 'Generate report' });
  await expect(btn).toBeDisabled();
  await page
    .getByRole('tree', { name: 'Sources' })
    .getByRole('treeitem', { name: /^Production/ })
    .click();
  await expect(btn).toBeEnabled();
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
  await generate(page);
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
    test(`report and saved list render cleanly: ${theme}, ${vp.name} px`, async ({ browser }) => {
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
      await page.clock.setFixedTime(NOW);
      await page.goto('/reports');
      await settle(page);
      await page.screenshot({ path: `${SHOTS}/landing-${theme}-${vp.name}.png`, fullPage: true });
      await page.goto('/reports/energy-usage');
      await settle(page);
      const tree = page.getByRole('tree', { name: 'Sources' });
      for (const n of ['Main Incomer', 'Production', 'Utilities'])
        await tree.getByRole('treeitem', { name: new RegExp(`^${n}`) }).click();
      await page.getByRole('radio', { name: 'Last month', exact: true }).click();
      await page.getByRole('button', { name: 'Generate report' }).click();
      const report = page.getByRole('article', { name: 'Energy usage report' });
      await expect(report).toBeVisible();
      await expect(page.getByRole('status').filter({ hasText: /Saved\./ })).toBeVisible();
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
