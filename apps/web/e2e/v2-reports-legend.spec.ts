import { expect, test, type Page } from './support/test';
import { settle } from './support/watch';

/**
 * A saved run with one series per source (its sources may overlap): the legend never lies on the chart, and
 * every source is named in the tables. Long names, so the legend needs many lines.
 */
test.use({ ui: 'v2', reducedMotion: 'reduce' });

const names = (n: number) =>
  Array.from({ length: n }, (_, i) => `Compressor house and utilities feeder ${i + 1}`);

const run = (n: number) => ({
  schemaVersion: 1,
  template: 'energy_usage',
  siteId: 'site1',
  siteName: 'Demo Plant',
  tz: 'Asia/Karachi',
  generatedAt: '2026-12-01T09:00:00+05:00',
  generatedBy: 'Tester',
  period: {
    preset: 'custom',
    label: 'Custom',
    from: '2026-11-01T00:00:00+05:00',
    to: '2026-11-03T00:00:00+05:00',
  },
  rollup: 'day',
  tagKey: 'e_act_del',
  unit: 'kWh',
  includeQuality: true,
  sources: names(n).map((label, i) => ({
    id: `s${i}`,
    label,
    mode: 'device',
    meterCount: 1,
    total: 2 * (i + 1),
    complete: true,
    partialBuckets: 0,
    gapBuckets: 0,
    resetBuckets: 0,
    missingBuckets: 0,
  })),
  buckets: ['01', '02'].map((d) => ({
    ts: `2026-11-${d}T00:00:00+05:00`,
    values: names(n).map((_, i) => i + 1),
    flags: 0,
  })),
  notes: [],
});

/** Stores the run in the mock library and opens it. */
async function openRun(page: Page, n: number, doc = run(n)) {
  const id = await page.evaluate(
    async ([body, name]) => {
      const r = await fetch('/api/v1/library/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'report',
          scope: 'private',
          siteId: 'site1',
          name,
          folder: 'Energy usage',
          doc: body,
        }),
      });
      if (r.status !== 201) throw new Error(`save failed: ${r.status} ${await r.text()}`);
      return ((await r.json()) as { id: string }).id;
    },
    [doc, `Legend ${n}`] as const,
  );
  await page.goto(`/saved-reports/${id}`);
  const report = page.locator('.rep-doc');
  await expect(report.locator('.rep-chart canvas')).toBeVisible();
  return report;
}

async function start(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/saved-reports');
  await settle(page);
}

for (const width of [1366, 390]) {
  test(`the chart legend never covers the chart, on screen and in print, ${width} px`, async ({
    page,
  }) => {
    await start(page, width);
    for (const n of [5, 6, 25, 26, 60]) {
      await page.emulateMedia({ media: 'screen' });
      const report = await openRun(page, n);
      const legend = report.getByRole('list', { name: 'Chart legend' });
      const note = report.getByText('Chart legend not shown');
      for (const media of ['screen', 'print'] as const) {
        await page.emulateMedia({ media });
        // a phone screen leaves the list out above 5 sources; paper has it up to 25
        const shown = n <= (media === 'screen' && width <= 600 ? 5 : 25);
        // by role: what is hidden is hidden from a screen reader too
        await expect(legend.getByRole('listitem'), `${n} ${media}`).toHaveCount(shown ? n : 0);
        await expect(note, `${n} ${media}`).toBeVisible({ visible: !shown });
        const chart = (await report.locator('.rep-chart canvas').boundingBox())!;
        const under = (await (shown ? legend : note).boundingBox())!;
        expect(under.y, `${n} ${media}: below the chart`).toBeGreaterThanOrEqual(
          chart.y + chart.height - 1,
        );
        expect(chart.height, `${n} ${media}: chart keeps its height`).toBeGreaterThanOrEqual(299);
        const table = (await report.locator('.rep-tbl').first().boundingBox())!;
        expect(table.y, `${n} ${media}: table below the legend`).toBeGreaterThanOrEqual(
          under.y + under.height,
        );
      }
      const heads = await report.locator('.rep-bysource thead th').allTextContents();
      expect(names(n).filter((s) => !heads.includes(`${s} (kWh)`))).toEqual([]);
    }
  });
}

test('paper gets the same legend from a phone as from a desktop, also after a resize', async ({
  page,
}) => {
  const printed = async () => {
    await page.emulateMedia({ media: 'print' });
    const items = await page
      .locator('.rep-doc')
      .getByRole('list', { name: 'Chart legend' })
      .getByRole('listitem')
      .allTextContents();
    const sentence = await page.getByText('Chart legend not shown').isVisible();
    await page.emulateMedia({ media: 'screen' });
    return { items, sentence };
  };
  await start(page, 390);
  await openRun(page, 25);
  const phone = await printed();
  await page.setViewportSize({ width: 1366, height: 900 });
  const widened = await printed();
  await start(page, 1366);
  await openRun(page, 25);
  const desktop = await printed();
  expect(desktop).toEqual({ items: names(25), sentence: false });
  expect(phone).toEqual(desktop);
  expect(widened).toEqual(desktop);
});

test('the dots print, and a long unbroken name wraps inside the report', async ({ page }) => {
  await start(page, 390);
  const long = run(5);
  long.sources[0]!.label = 'X'.repeat(120);
  const report = await openRun(page, 5, long);
  const legend = report.getByRole('list', { name: 'Chart legend' });
  const dot = legend.locator('span[aria-hidden]').first();
  expect(await dot.evaluate((e) => getComputedStyle(e).printColorAdjust)).toBe('exact');
  const box = (await legend.boundingBox())!;
  const item = (await legend.getByRole('listitem').first().boundingBox())!;
  expect(item.x).toBeGreaterThanOrEqual(box.x - 1);
  expect(item.x + item.width).toBeLessThanOrEqual(box.x + box.width + 1);
  expect(await legend.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
});
