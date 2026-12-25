import { expect, test } from './support/test';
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

for (const { width, sizes } of [
  { width: 1366, sizes: [5, 6, 25, 26, 60] },
  { width: 390, sizes: [5, 6, 25, 26, 60] },
]) {
  test(`the chart legend never covers the chart, on screen and in print, ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/saved-reports');
    await settle(page);
    for (const n of sizes) {
      await page.emulateMedia({ media: 'screen' });
      const id = await page.evaluate(
        async ([doc, name]) => {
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
        [run(n), `Legend ${n}`] as const,
      );
      await page.goto(`/saved-reports/${id}`);
      const report = page.locator('.rep-doc');
      await expect(report.locator('.rep-chart canvas')).toBeVisible();
      const shown = n <= (width < 600 ? 5 : 25);
      const legend = report.getByRole('list', { name: 'Chart legend' });
      const note = report.getByText('Chart legend not shown');
      for (const media of ['screen', 'print'] as const) {
        await page.emulateMedia({ media });
        await expect(legend.getByRole('listitem'), `${n} ${media}`).toHaveCount(shown ? n : 0);
        await expect(note, `${n} ${media}`).toHaveCount(shown ? 0 : 1);
        const chart = (await report.locator('.rep-chart canvas').boundingBox())!;
        const under = (await (shown ? legend : note).boundingBox())!;
        expect(under.y, `${n} ${media}: below the chart`).toBeGreaterThanOrEqual(
          chart.y + chart.height - 1,
        );
        expect(chart.height, `${n} ${media}: chart keeps its height`).toBeGreaterThanOrEqual(299);
      }
      const heads = await report.locator('.rep-bysource thead th').allTextContents();
      expect(names(n).filter((s) => !heads.includes(`${s} (kWh)`))).toEqual([]);
    }
  });
}
