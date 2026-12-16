import { expect, test, type Locator, type Page } from '@playwright/test';
import { freezeMockupClock } from './support/clock';

// B-5 (G24): small screen fixes. Each check reads the drawn pixels of a chart canvas, so a regression that only
// moves a label by a few pixels is still caught.

async function open(page: Page, path: string, width = 1366, height = 768) {
  await page.setViewportSize({ width, height });
  await freezeMockupClock(page);
  await page.goto(`${path}?ui=v2&fixture=mockup`);
}

/** Number of drawn (not fully transparent) pixels of `canvas` in a box given in CSS pixels of the canvas. */
function inkIn(canvas: Locator, box: { x0: number; y0: number; x1: number; y1: number }) {
  return canvas.evaluate((el, b) => {
    const c = el as HTMLCanvasElement;
    const k = c.width / c.clientWidth;
    const w = Math.max(1, Math.round((b.x1 - b.x0) * k));
    const h = Math.max(1, Math.round((b.y1 - b.y0) * k));
    const d = c.getContext('2d')!.getImageData(Math.round(b.x0 * k), Math.round(b.y0 * k), w, h);
    let n = 0;
    for (let i = 3; i < d.data.length; i += 4) if (d.data[i]! > 0) n++;
    return n;
  }, box);
}

test.describe('screen fixes (B-5, G24)', () => {
  test('cost: the tariff link does not cover the top of the chart axis', async ({ page }) => {
    await open(page, '/dashboards/plant-energy/cost');
    const notes = page.getByTestId('tariff-not-set');
    await expect(notes.first()).toBeVisible();
    const count = await notes.count();
    expect(count).toBeGreaterThan(0);
    let checked = 0;
    for (let i = 0; i < count; i++) {
      const note = notes.nth(i);
      const body = note.locator('xpath=..');
      const canvas = body.locator('canvas').first();
      await expect(canvas).toBeVisible();
      // let the chart finish drawing, then look at the strip the note sits on
      await page.waitForTimeout(800);
      const strip = await note.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const p = el.parentElement!.getBoundingClientRect();
        return { x0: r.left - p.left, x1: r.right - p.left, y1: r.bottom - p.top };
      });
      // The cartesian charts keep the strip clear (a pie centres its plot and has no axis to cover).
      const kind = await canvas.evaluate((el) =>
        el.closest('[aria-label]')?.getAttribute('aria-label'),
      );
      if (kind?.includes('by area') || kind?.includes('per day')) {
        checked++;
        const ink = await inkIn(canvas, { x0: strip.x0, y0: 0, x1: strip.x1, y1: strip.y1 });
        expect(ink, `chart ink under the tariff link of card ${i}`).toBe(0);
      }
    }
    expect(checked, 'cartesian cost charts checked').toBeGreaterThanOrEqual(3);
  });

  test('power quality: no axis title is cut at the left edge of its card', async ({ page }) => {
    await open(page, '/dashboards/operations/pq');
    const charts = page.locator('.op-pq-chart canvas');
    await expect(charts.first()).toBeVisible();
    await page.waitForTimeout(1500);
    const n = await charts.count();
    expect(n).toBeGreaterThanOrEqual(4);
    for (let i = 0; i < n; i++) {
      const canvas = charts.nth(i);
      const h = await canvas.evaluate((el) => (el as HTMLCanvasElement).clientHeight);
      // the two leftmost pixel columns stay empty: the rotated title sits inside the canvas
      expect(await inkIn(canvas, { x0: 0, y0: 0, x1: 2, y1: h }), `chart ${i} left edge`).toBe(0);
    }
  });

  test('one-line: every name stays inside the drawing', async ({ page }) => {
    await open(page, '/diagrams/one-line');
    const svg = page.getByRole('group', { name: 'One-line diagram' });
    await expect(svg).toBeVisible();
    await expect(page.getByTestId('dg-supply-utility')).toBeVisible();
    const out = await svg.evaluate((el) => {
      const root = el.getBoundingClientRect();
      return [...el.querySelectorAll('text')]
        .filter((t) => (t.textContent ?? '').trim() !== '')
        .map((t) => ({ t: t.textContent, r: t.getBoundingClientRect() }))
        .filter(({ r }) => r.left < root.left - 0.5 || r.right > root.right + 0.5)
        .map(({ t }) => t);
    });
    expect(out).toEqual([]);
  });
});
