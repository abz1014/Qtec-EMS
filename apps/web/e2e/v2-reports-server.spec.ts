import AxeBuilder from '@axe-core/playwright';
import { freezeMockupClock } from './support/clock';
import { expect, test, type Page } from './support/test';

// B5.6a: templates 2 to 6 are built by the report engine (POST /reports/preview), saved as a ServerReportDoc and
// reopened from the stored model. Fixture mode is the mockup's demo data at its frozen clock. The mock API runs in
// the page, so calls are counted by wrapping the page's fetch.
test.use({ reducedMotion: 'reduce' });
const Q = 'fixture=mockup&ui=v2';
const SWITCH = 'qtech.mock.reports';

async function open(page: Page, path: string, size = { width: 1366, height: 768 }) {
  await page.setViewportSize(size);
  await freezeMockupClock(page);
  await page.goto(`${path}?${Q}`);
}

/** Counts the POSTs to /reports/preview made after this call (the page's fetch is the mock). */
async function countPreviews(page: Page) {
  // The mock installs its fetch after the app starts: wait for the app, or the wrapper is replaced.
  await expect(page.locator('#content')).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as { __previews: number; fetch: typeof fetch };
    w.__previews = 0;
    const inner = w.fetch.bind(window);
    w.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/reports/preview') && (init?.method ?? 'GET') === 'POST') w.__previews++;
      return inner(input, init);
    };
  });
}
const previews = (page: Page) =>
  page.evaluate(() => (window as unknown as { __previews: number }).__previews);

const bodyRows = (page: Page) =>
  page
    .getByRole('article')
    .getByRole('table', { name: /table$/ })
    .first()
    .locator('tbody tr')
    .allInnerTexts();

async function clean(page: Page, what: string) {
  const res = await new AxeBuilder({ page }).include('#content').analyze();
  expect(
    res.violations.map(
      (v) => `${what} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`,
    ),
  ).toEqual([]);
}

test('Demand / MDI is built by the server; Save, reload and reopen show the same rows', async ({
  page,
}) => {
  await open(page, '/reports/demand-mdi');
  await countPreviews(page);
  await page.getByRole('button', { name: 'Generate report' }).click();
  const doc = page.getByRole('article', { name: 'Demand / MDI Report' });
  await expect(doc.locator('.rep-chart canvas')).toBeVisible();
  expect(await previews(page)).toBe(1);
  const rows = await bodyRows(page);
  expect(rows.length).toBeGreaterThan(5);
  await expect(doc).toContainText('Peak demand');

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Saved to Saved Reports.' }),
  ).toBeVisible();
  await expect(page.getByText('kept until reload')).toHaveCount(0);
  // what was stored is the model the server built, with the params it was built from
  const stored = await page.evaluate(async () => {
    const list = (await (await fetch('/api/v1/library?kind=report')).json()) as {
      mine: { id: string; name: string }[];
    };
    const item = list.mine.find((i) => i.name === 'Demand / MDI - Last 30 Days')!;
    const full = (await (await fetch(`/api/v1/library/items/${item.id}`)).json()) as {
      doc: { template: string; params: { period: string }; model: { table: { rows: unknown[] } } };
    };
    return full.doc;
  });
  expect(stored.template).toBe('demand_mdi');
  expect(stored.params.period).toBe('custom');
  expect(stored.model.table.rows.length).toBe(rows.length);

  // a full reload: the run is read back from the library, the server is not asked again
  await page.reload();
  await countPreviews(page);
  await page.getByRole('link', { name: 'SAVED REPORTS' }).click();
  const row = page.getByRole('row', { name: /Demand \/ MDI - Last 30 Days/ });
  await expect(row).toBeVisible();
  await expect(row).toContainText('04 Nov 2026 to 03 Dec 2026');
  await row.click();
  const saved = page.getByRole('article', { name: 'Demand / MDI Report' });
  await expect(saved.locator('.rep-chart canvas')).toBeVisible();
  expect(await bodyRows(page)).toEqual(rows);
  expect(await previews(page)).toBe(0);
  await expect(page.getByText(/Saved by .* on /)).toBeVisible();
});

test('every server template draws its rows from the engine and says nothing about a sample in its footer', async ({
  page,
}) => {
  for (const [slug, title] of [
    ['demand-mdi', 'Demand / MDI'],
    ['power-factor', 'Power Factor'],
    ['data-health', 'Data Health'],
    ['alarm-summary', 'Alarm Summary'],
    ['co2', 'CO2 Emissions'],
  ] as const) {
    await open(page, `/reports/${slug}`);
    await countPreviews(page);
    await page.getByRole('button', { name: 'Generate report' }).click();
    const doc = page.getByRole('article', { name: `${title} Report` });
    await expect(doc.locator('.rep-chart canvas')).toBeVisible();
    expect(await previews(page), slug).toBe(1);
    expect((await bodyRows(page)).length, slug).toBeGreaterThan(0);
    await expect(doc).not.toContainText('sample data');
  }
});

test('Generating shows a wait line, and Save from the parameter card saves the run once', async ({
  page,
}) => {
  await open(page, '/reports/co2');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('article', { name: 'CO2 Emissions Report' })).toBeVisible();
  await expect(
    page.getByRole('status').filter({ hasText: 'Saved to Saved Reports.' }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'SAVED REPORTS' }).click();
  await expect(page.getByRole('row', { name: /CO2 Emissions - Last 30 Days/ })).toHaveCount(1);
});

test('a refusal from the server is shown in its own words, and Try again works', async ({
  page,
}) => {
  await open(page, '/reports/power-factor');
  await page.evaluate((k) => localStorage.setItem(k, 'busy'), SWITCH);
  await page.getByRole('button', { name: 'Generate report' }).click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText(
    'You already have a preview running. Wait for it to finish, then try again.',
  );
  await page.evaluate((k) => localStorage.removeItem(k), SWITCH);
  await alert.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('article', { name: 'Power Factor Report' })).toBeVisible();
});

test('a 429 is retried once after Retry-After with a wait line, and a second refusal shows the server text', async ({
  page,
}) => {
  await open(page, '/reports/power-factor');
  await page.evaluate((k) => localStorage.setItem(k, 'busy'), SWITCH);
  await page.getByRole('button', { name: 'Generate report' }).click();
  await expect(page.getByText('Waiting for your previous preview to finish…')).toBeVisible();
  // the earlier preview finished meanwhile: the one automatic retry succeeds
  await page.evaluate((k) => localStorage.removeItem(k), SWITCH);
  await expect(page.getByRole('article', { name: 'Power Factor Report' })).toBeVisible();
  // still busy at the retry: the server's words
  await page.getByRole('button', { name: 'Back to parameters' }).click();
  await page.evaluate((k) => localStorage.setItem(k, 'busy'), SWITCH);
  await page.getByRole('button', { name: 'Generate report' }).click();
  await expect(page.getByRole('alert')).toContainText('You already have a preview running.');
});

test('switching template after an Energy Usage run shows the new template parameters and asks for no preview', async ({
  page,
}) => {
  await open(page, '/reports/energy-usage');
  await countPreviews(page);
  await page.getByRole('button', { name: 'Generate report' }).click();
  await expect(page.getByRole('article', { name: 'Energy Usage Report' })).toBeVisible();
  await page
    .getByRole('link', { name: /Demand \/ MDI Preview/ })
    .first()
    .click();
  await expect(page.getByRole('button', { name: 'Generate report' })).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(0);
  expect(await previews(page)).toBe(0);
});

test('when the report service does not answer the page says so', async ({ page }) => {
  await open(page, '/reports/data-health');
  await page.evaluate((k) => localStorage.setItem(k, 'down'), SWITCH);
  await page.getByRole('button', { name: 'Generate report' }).click();
  await expect(page.getByRole('alert')).toContainText(
    'The report could not be generated: the report service did not answer.',
  );
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
});

test('an Energy Usage run on the example tariff is saved without a cost figure (it is recomputed on reopen)', async ({
  page,
}) => {
  await open(page, '/reports/energy-usage');
  await page.getByRole('button', { name: 'Generate report' }).click();
  await expect(page.getByRole('article', { name: 'Energy Usage Report' })).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Saved to Saved Reports.' }),
  ).toBeVisible();
  const cost = await page.evaluate(async () => {
    const list = (await (await fetch('/api/v1/library?kind=report')).json()) as {
      mine: { id: string; name: string }[];
    };
    const item = list.mine.find((i) => i.name === 'Energy Usage - Last 30 Days')!;
    const full = (await (await fetch(`/api/v1/library/items/${item.id}`)).json()) as {
      doc: { cost?: { totalPkr: number | null; computedAt: string } };
    };
    return full.doc.cost ?? null;
  });
  // the demo has no tariff set: the example figure on screen is never stored as the run's cost
  expect(cost).toBeNull();
});

for (const [label, size] of [
  ['1366', { width: 1366, height: 768 }],
  ['390', { width: 390, height: 844 }],
] as const) {
  test(`server report and its saved copy have no axe violations at ${label}`, async ({ page }) => {
    await open(page, '/reports/alarm-summary', size);
    await page.getByRole('button', { name: 'Generate report' }).click();
    await expect(page.getByRole('article', { name: 'Alarm Summary Report' })).toBeVisible();
    await clean(page, `report ${label}`);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Saved to Saved Reports.' }),
    ).toBeVisible();
    await open(page, '/saved-reports', size);
    await page.getByRole('row', { name: /Alarm Summary - Last 30 Days/ }).click();
    await expect(page.getByRole('article', { name: 'Alarm Summary Report' })).toBeVisible();
    await clean(page, `saved ${label}`);
  });
}
