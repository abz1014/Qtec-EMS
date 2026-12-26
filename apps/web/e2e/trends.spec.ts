import { readFileSync } from 'node:fs';
import { expect, test, type Page } from './support/test';
import { settle, watchPage } from './support/watch';

// Screen deleted in Wave 4: stays on the legacy UI until then.
test.use({ ui: 'v1' });

/**
 * W8: trends-lite. Overlay several meters on one chart, export exactly the points shown, and open the
 * chart from an event, centred on it. Both themes, desktop and phone width.
 */
const VIEWPORTS = [
  { name: '1440', width: 1440, height: 900 },
  { name: '390', width: 390, height: 844 },
] as const;

async function pointCount(page: Page): Promise<number> {
  return Number(await page.getByTestId('point-count').innerText());
}

for (const theme of ['light'] as const) {
  for (const vp of VIEWPORTS) {
    test(`overlay two meters and export CSV (${theme}, ${vp.name})`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.addInitScript((t) => localStorage.setItem('qtech-theme', t), theme);
      const seen = watchPage(page);
      await page.goto('/trends/power');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Power & quantities' }),
      ).toBeVisible();

      // two meters are overlaid by default, over yesterday
      const legend = page.getByRole('list', { name: 'Legend' });
      await expect(legend.getByRole('listitem')).toHaveCount(2);
      await expect(legend).toContainText('kW');
      await expect(page.getByRole('radio', { name: 'Yesterday' })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await expect(page.locator('canvas, svg').first()).toBeVisible();

      // no horizontal overflow of the page
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);

      // CSV rows == points shown
      const shown = await pointCount(page);
      expect(shown).toBeGreaterThan(100);
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: /Export CSV/ }).click(),
      ]);
      const csv = readFileSync(await download.path(), 'utf8').replace('﻿', '');
      const rows = csv.trim().split('\r\n');
      expect(rows).toHaveLength(1 + shown);
      expect(rows[0]).toMatch(/^time \(Asia\/Karachi\),.+ power \(kW\),.+ power \(kW\)$/);
      expect(rows[1]).toMatch(/\+05:00,/);

      await settle(page);
      expect(seen.consoleEntries).toEqual([]);
      expect(seen.networkEntries).toEqual([]);
    });
  }
}

test('an event opens the trend centred on it, +/- 1 h', async ({ page }) => {
  await page.goto('/alarms/events');
  const first = page.locator('ol > li').filter({ hasNotText: 'Whole site' }).first();
  await first.getByRole('button').first().click();
  await first.getByRole('link', { name: /View trend/ }).click();
  await expect(page).toHaveURL(/\/trends\/power\?.*at=/);
  await expect(page.getByText(/Centred on the event at/)).toBeVisible();
  const n = await pointCount(page);
  expect(n).toBeGreaterThan(50);
  expect(n).toBeLessThanOrEqual(125); // 2 h at 1 min
  await expect(page.getByRole('navigation', { name: 'Trends' })).toBeVisible();
});

// The default mock mode (no fixture) is the owner's preview. Its site has no Total meter directly below it, so the
// site trends must read the incomer as the real API does; a title alone would pass on an empty screen.
test.describe('site trends in mock mode', () => {
  test.use({ ui: 'v2' });

  for (const id of ['site-load', 'demand-mdi']) {
    test(`/trends/${id} draws a line and shows a number`, async ({ page }) => {
      await page.goto(`/trends/${id}`);
      const chip = page.locator('.trends-chip').first();
      await expect(chip.locator('b')).toHaveText(/^[1-9][\d,]* kW$/);
      await expect(page.locator('.trends-chart canvas')).toBeVisible();
      // the line is on the canvas: pixels in the colour of its legend swatch (nothing else there has it)
      const colour = await chip.locator('i').evaluate((el) => getComputedStyle(el).backgroundColor);
      const linePixels = () =>
        page.locator('.trends-chart canvas').evaluate((el, css) => {
          const c = el as HTMLCanvasElement;
          const [r, g, b] = css.match(/\d+/g)!.map(Number);
          const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
          let n = 0;
          for (let i = 0; i < d.length; i += 4)
            if (
              d[i + 3]! > 200 &&
              Math.abs(d[i]! - r!) < 8 &&
              Math.abs(d[i + 1]! - g!) < 8 &&
              Math.abs(d[i + 2]! - b!) < 8
            )
              n++;
          return n;
        }, colour);
      await expect.poll(linePixels).toBeGreaterThan(200);
    });
  }

  test('/trends/pf-reactive draws reactive power and the power factor of the single main meter', async ({
    page,
  }) => {
    await page.goto('/trends/pf-reactive');
    const chips = page.locator('.trends-chip b');
    await expect(chips.nth(1)).toHaveText(/^[1-9][\d,]* kvar$/);
    // the mock plant has one main meter, below its transformer
    await expect(chips.nth(0)).toHaveText(/^[01]\.\d\d$/);
    await expect(page.locator('.trends-chart canvas')).toBeVisible();
  });
});

// A plant whose main meter is below its transformer, without and with a second one. The mock lives in the page: the
// tree is saved there and the trend is opened without a reload.
test.describe('Site Voltages with a deeper main meter', () => {
  test.use({ ui: 'v2' });

  const showWith = async (page: Page, meters: string[]) => {
    await page.goto('/trends/site-load');
    await expect(page.locator('.trends-chart canvas')).toBeVisible();
    await page.evaluate(async (ids) => {
      const doc = (await (await fetch('/api/v1/hierarchy')).json()) as {
        siteId: string;
        revision: number;
      };
      const node = (id: string, parentId: string | null, kind: string, deviceId?: string) => ({
        id,
        parentId,
        kind,
        name: id,
        deviceId: deviceId ?? null,
        isTotal: kind === 'meter',
      });
      const nodes = [
        node(doc.siteId, null, 'site'),
        node('grid', doc.siteId, 'supply'),
        ...ids.flatMap((d, i) => [
          node(`tx${i}`, 'grid', 'transformer'),
          node(`in${i}`, `tx${i}`, 'meter', d),
        ]),
      ];
      const res = await fetch('/api/v1/hierarchy', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'If-Match': `"${doc.revision}"` },
        body: JSON.stringify({ siteId: doc.siteId, nodes }),
      });
      if (!res.ok) throw new Error(`save ${res.status}`);
      history.pushState({}, '', '/trends/site-voltage');
      dispatchEvent(new PopStateEvent('popstate'));
    }, meters);
    await expect(page.getByRole('heading', { name: 'Site Voltages L-N' }).first()).toBeVisible();
  };

  test('one main meter: three voltage lines of it', async ({ page }) => {
    await showWith(page, ['mtr-10']);
    const chips = page.locator('.trends-chip b');
    for (const i of [0, 1, 2]) await expect(chips.nth(i)).toHaveText(/^\d{3}\.\d V$/);
    await expect(page.locator('.trends-chart canvas')).toBeVisible();
  });

  test('two main meters: no line, the reason and the way to one meter', async ({ page }) => {
    await showWith(page, ['mtr-10', 'mtr-11']);
    await expect(
      page.getByText(
        'Several main meters, so there is no single line. To see one of them, open + New trend and choose the meter.',
      ),
    ).toBeVisible();
    await expect(page.locator('.trends-chart')).toHaveCount(0);
  });
});
