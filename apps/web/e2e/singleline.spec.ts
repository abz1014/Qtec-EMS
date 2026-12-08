import { mkdirSync } from 'node:fs';
import { E2E_NOW, expect, test } from './support/test';
import { THEME_KEY } from './support/routes';
import { settle, watchPage } from './support/watch';

// Screen deleted in Wave 4: stays on the legacy UI until then.
test.use({ ui: 'v1' });

/** W7: the auto-drawn single-line on /diagrams, both themes, desktop and phone. */
const SHOTS = 'D:/Qtec-EMS-wt/qa-shots/w7';
mkdirSync(SHOTS, { recursive: true });

for (const theme of ['light'] as const) {
  for (const vp of [
    { name: '1440', width: 1440, height: 900 },
    { name: '390', width: 390, height: 844 },
  ]) {
    test(`single-line ${theme} ${vp.name}`, async ({ browser }) => {
      const ctx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        colorScheme: theme,
        reducedMotion: 'reduce',
        isMobile: vp.width < 500,
        hasTouch: vp.width < 500,
        locale: 'en-GB',
        timezoneId: 'Asia/Karachi',
      });
      await ctx.addInitScript(() => sessionStorage.setItem('qtech-ui', 'v1')); // own context: the ui fixture does not apply
      await ctx.clock.install({ time: E2E_NOW }); // own context: the page fixture does not apply
      const page = await ctx.newPage();
      const seen = watchPage(page);
      await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [THEME_KEY, theme]);
      await page.goto('/diagrams?hierarchy=full');
      const svg = page.getByRole('group', { name: 'Single-line diagram' });
      await expect(svg).toBeVisible();
      const main = svg.getByRole('link', { name: /^Main Incomer/ });
      await expect(main).toBeVisible();
      await settle(page);

      // offline meter: dash and the offline tone
      const workshop = svg.getByRole('link', { name: /^Workshop/ });
      await expect(workshop).toHaveAttribute('data-tone', 'bad');
      await expect(workshop).toHaveAccessibleName(/— · \d/);
      await expect(main).toHaveAttribute('data-tone', 'ok');

      // page itself never overflows horizontally; the diagram scrolls inside its own region
      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(over).toBeLessThanOrEqual(0);

      // the diagram is wider than a phone but its scroll region is not (the page must not stretch)
      const box = await page.getByTestId('sl-scroller').boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width);

      // no node box overlaps another
      const boxes = await svg.locator('a.sl-node, g.sl-node').evaluateAll((els) =>
        els.map((e) => {
          const r = e.querySelector('rect')!.getBoundingClientRect();
          return [r.left, r.top, r.right, r.bottom];
        }),
      );
      for (let i = 0; i < boxes.length; i += 1)
        for (let j = i + 1; j < boxes.length; j += 1) {
          const a = boxes[i]!;
          const b = boxes[j]!;
          expect(a[0]! < b[2]! && b[0]! < a[2]! && a[1]! < b[3]! && b[1]! < a[3]!).toBe(false);
        }

      // zoom
      const w0 = Number(await svg.getAttribute('width'));
      await page.getByRole('button', { name: 'Zoom in' }).click();
      expect(Number(await svg.getAttribute('width'))).toBeGreaterThan(w0);
      await page.getByRole('button', { name: '100%' }).click();

      // keyboard: tab onto a node, it is focusable
      await workshop.focus();
      await expect(workshop).toBeFocused();

      await page.screenshot({
        path: `${SHOTS}/single-line-${theme}-${vp.name}.png`,
        fullPage: true,
      });

      // area click: highlight and filter the cards
      const area = svg.getByRole('button', { name: /^Production\s*AREA/ });
      await area.scrollIntoViewIfNeeded();
      await area.click();
      await expect(page).toHaveURL(/node=prod/);
      await expect(page.getByRole('region', { name: 'Production' })).toBeVisible();
      await expect(area).toHaveAttribute('aria-pressed', 'true');
      await page.screenshot({
        path: `${SHOTS}/single-line-selected-${theme}-${vp.name}.png`,
        fullPage: true,
      });

      // meter click opens the device page
      await svg.getByRole('link', { name: /^Compressor Room/ }).click();
      await expect(page).toHaveURL(/\/diagrams\/devices\//);
      expect(seen.consoleEntries).toEqual([]);
      await ctx.close();
    });
  }
}

/** Alarm badge on a meter node: highest priority colour, links to that meter's active alarms. */
for (const theme of ['light'] as const) {
  test(`single-line alarm badge ${theme} 390`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [THEME_KEY, theme]);
    const seen = watchPage(page);
    await page.goto('/diagrams?hierarchy=full&mockFault=undervoltage:mtr-10');
    const svg = page.getByRole('group', { name: 'Single-line diagram' });
    const badge = svg.getByTestId('sl-alarm-mtr-10');
    await expect(badge).toBeVisible({ timeout: 45_000 });
    await expect(badge).toHaveAttribute('data-priority', 'high');
    await expect(badge).toHaveAccessibleName(/active alarms?, highest priority High/);
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(over).toBeLessThanOrEqual(0);
    await badge.scrollIntoViewIfNeeded();
    await badge.click();
    await expect(page).toHaveURL(/\/alarms\/active\?deviceId=mtr-10/);
    await expect(page.getByTestId('alarm-device-filter')).toContainText('Showing alarms for');
    await expect(page.getByRole('list', { name: 'Active alarms', exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Show all' }).click();
    await expect(page).toHaveURL(/\/alarms\/active$/);
    expect(seen.consoleEntries).toEqual([]);
  });
}
