import { expect, test } from './support/test';
import { V2_NAV_LABELS } from './support/routes';
import { freezeMockupClock } from './support/clock';

test.use({ ui: 'v2' });

// Tablet widths: the v2 top bar must not clip its right cluster or scroll the page sideways (X3.1a, A8).
for (const [width, height] of [
  [768, 1024],
  [900, 700],
  [1024, 768],
  [1100, 768],
  [1279, 768],
  [1280, 768],
] as const) {
  test(`top bar fits at ${width}px`, async ({ page }) => {
    await freezeMockupClock(page);
    await page.setViewportSize({ width, height });
    await page.goto('/dashboards/plant-energy/summary');
    const bar = page.locator('#topbar');
    await expect(bar).toBeVisible();
    const m = await page.evaluate(() => {
      const t = document.querySelector('#topbar')!;
      const right = document.querySelector('#topbar .tb-right')!.getBoundingClientRect();
      // No tab label may wrap or be squeezed to a second line.
      const wrapped = [...document.querySelectorAll('#topbar .tab')]
        .filter((a) => a.getBoundingClientRect().height > 40)
        .map((a) => a.textContent);
      return {
        wrapped,
        barOver: t.scrollWidth - t.clientWidth,
        docOver: document.documentElement.scrollWidth - window.innerWidth,
        rightEnd: right.right,
      };
    });
    expect(m.wrapped, 'tab labels that wrap').toEqual([]);
    expect(m.barOver, 'top bar clipped (px)').toBeLessThanOrEqual(0);
    expect(m.docOver, 'page scrolls sideways (px)').toBeLessThanOrEqual(0);
    expect(m.rightEnd, 'right cluster inside the viewport').toBeLessThanOrEqual(width + 0.5);
    const nav = page.getByRole('navigation', { name: 'Main' });
    for (const label of V2_NAV_LABELS) {
      const link = nav.getByRole('link', { name: label, exact: true });
      await link.scrollIntoViewIfNeeded();
      const box = (await link.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
    }
  });
}
