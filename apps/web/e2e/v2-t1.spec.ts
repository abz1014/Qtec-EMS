import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { freezeMockupClock } from './support/clock';
import { powerTrendHref } from '../src/features/trends/link';

// T1: the redesign trends tab (system trends, builder, alarm window link). Runs on the mockup demo site, whose
// data ends on 03 Dec 2026, so every test pins the browser clock there (support/clock.ts).
const FROM = Date.UTC(2026, 11, 3, 7, 36); // 12:36 PKT
const TO = Date.UTC(2026, 11, 3, 9, 36); // 14:36 PKT
const url = (path: string) => `${path}${path.includes('?') ? '&' : '?'}ui=v2&fixture=mockup`;

test.beforeEach(async ({ page }) => {
  await freezeMockupClock(page);
});

const canvas = (page: Page) => page.locator('#content canvas').first();

test.describe('trends v2', () => {
  test('every trends route has the h1 of its title', async ({ page }) => {
    const routes: [string, string][] = [
      ['site-load', 'Site Load'],
      ['site-voltage', 'Site Voltages L-N'],
      ['current-phase', 'Current per Phase'],
      ['pf-reactive', 'PF & Reactive'],
      ['demand-mdi', 'Demand vs MDI'],
      ['energy-meter', 'Energy by Meter'],
      ['new', 'New trend'],
    ];
    for (const [id, title] of routes) {
      await page.goto(url(`/trends/${id}`));
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
    }
  });

  test('library to viewer: the six system trends, period change and CSV', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/site-load'));
    await expect(page.getByRole('heading', { level: 2, name: 'Site Load' })).toBeVisible();
    await expect(page.locator('.g-sub')).toHaveText(
      '02 Dec 2026 22:00 – 03 Dec 2026 21:16 (Pakistan Time)',
    );
    await expect(canvas(page)).toBeVisible();
    await expect(page.locator('.trends-chip').first()).toContainText('Site load');
    await expect(page.locator('.trends-chip b').first()).toContainText('kW');
    await expect(page.locator('.trends-live')).toHaveText('Live');

    await page.getByRole('combobox', { name: 'Period' }).selectOption('yesterday');
    await expect(page.locator('.trends-live')).toHaveText('Historical');
    await expect(page.locator('.g-sub')).toContainText('02 Dec 2026 06:00');

    const dl = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).click();
    const file = await dl;
    expect(file.suggestedFilename()).toBe('site-load-yesterday.csv');

    await page.locator('#library').getByText('Site Voltages L-N').click();
    await expect(page).toHaveURL(/\/trends\/site-voltage/);
    await expect(page.getByRole('heading', { level: 2, name: 'Site Voltages L-N' })).toBeVisible();
    await expect(page.locator('.trends-chip')).toHaveCount(6);
    await page.locator('#library').getByText('Energy by Meter').click();
    await expect(page.getByRole('heading', { level: 2, name: 'Energy by Meter' })).toBeVisible();
    await expect(canvas(page)).toBeVisible();
  });

  test('builder: pick meters and a quantity, plot, export CSV', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/new'));
    await expect(page.getByRole('heading', { level: 2, name: 'New trend' })).toBeVisible();
    await expect(page.locator('.trends-cnt')).toHaveText('3 selected');
    await expect(canvas(page)).toBeVisible();
    await expect(page.locator('.trends-chip')).toHaveCount(3);

    await page.getByRole('combobox', { name: 'Quantity' }).selectOption('vln');
    await page.getByLabel('Stacked tiles (one chart per series)').check();
    await page.getByRole('button', { name: 'Plot', exact: true }).click();
    await expect(page.locator('.trends-tile')).toHaveCount(3);
    await expect(page.locator('.g-sub')).toContainText('V L-N avg - ');

    const dl = page.waitForEvent('download');
    await page.locator('.trends-acts').getByRole('button', { name: 'Export CSV' }).click();
    expect((await dl).suggestedFilename()).toBe('new-trend.csv');

    // kWh comes from the energy counters (per hour, per day on long ranges), not from average kW.
    await page.getByRole('combobox', { name: 'Quantity' }).selectOption('kwh');
    await page.getByLabel('Stacked tiles (one chart per series)').uncheck();
    await page.getByRole('combobox', { name: 'Period' }).last().selectOption('last_7d');
    await page.getByRole('button', { name: 'Plot', exact: true }).click();
    await expect(page.locator('.g-sub')).toContainText('kWh - ');
    await expect(page.locator('.trends-chip b').first()).toContainText('kWh');
    await expect(canvas(page)).toBeVisible();

    // Seven meters selected: only six are plotted, and the page says so.
    const boxes = page.locator('.trends-meters input[type=checkbox]');
    const n = await boxes.count();
    for (let i = 0; i < n; i++) if (!(await boxes.nth(i).isChecked())) await boxes.nth(i).check();
    await expect(page.locator('.trends-warn')).toContainText('Maximum 6 series');
  });

  test('alarm window link applies from, to and the setpoint', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url(`/trends/site-voltage?from=${FROM}&to=${TO}&mark=253`));
    await expect(page.locator('.g-sub')).toHaveText(
      '03 Dec 2026 12:36 – 03 Dec 2026 14:36 (Pakistan Time)',
    );
    const period = page.getByRole('combobox', { name: 'Period' });
    await expect(period).toHaveValue('window');
    await expect(period.locator('option').first()).toHaveText('Alarm window');
    await expect(page.locator('.trends-live')).toHaveText('Historical');
    await expect(canvas(page)).toBeVisible();
    // Leaving the window for a preset period works and the link is no longer applied.
    await period.selectOption('last_24h');
    await expect(page.locator('.g-sub')).toContainText('02 Dec 2026 22:00');
  });

  test('bad values in the link are ignored', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url(`/trends/site-voltage?from=abc&to=${TO}&mark=%3Cimg%20src%3Dx%3E`));
    await expect(page.getByRole('combobox', { name: 'Period' })).toHaveValue('last_24h');
    await expect(canvas(page)).toBeVisible();
    await page.goto(url(`/trends/site-voltage?from=${TO}&to=${FROM}&mark=Infinity`));
    await expect(page.getByRole('combobox', { name: 'Period' })).toHaveValue('last_24h');
    await expect(canvas(page)).toBeVisible();
    expect(errors).toEqual([]);
  });

  for (const [w, h] of [
    [1366, 768],
    [390, 844],
  ] as const) {
    for (const path of [
      '/trends/site-load',
      '/trends/new',
      `/trends/site-voltage?from=${FROM}&to=${TO}&mark=253`,
    ]) {
      test(`axe clean and no horizontal scroll: ${path.split('?')[0]} at ${w}px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: w, height: h });
        await page.goto(url(path));
        await expect(canvas(page)).toBeVisible();
        const res = await new AxeBuilder({ page }).include('#content').analyze();
        expect(
          res.violations.map(
            (v) =>
              `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 90) + (n.any[0]?.message ?? '')).join(' / ')}`,
          ),
        ).toEqual([]);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth,
        );
        expect(overflow, 'horizontal scroll').toBe(false);
      });
    }
  }

  test.describe('legacy v1 links', () => {
    const AT = Date.UTC(2026, 11, 3, 8, 0); // 13:00 PKT

    test('powerTrendHref at: same meters, quantity and +/- 1 h window', async ({ page }) => {
      await page.goto(url(powerTrendHref({ deviceIds: ['m02', 'm04'], quantity: 'v', at: AT })));
      await expect(page).toHaveURL(/\/trends\/new\?meters=m02%2Cm04&qty=v&at=/);
      await expect(page.locator('.trends-cnt')).toHaveText('2 selected');
      await expect(page.getByRole('combobox', { name: 'Quantity' })).toHaveValue('vln');
      await expect(page.getByRole('combobox', { name: 'Period' })).toHaveValue('window');
      await expect(page.locator('.g-sub')).toHaveText(
        'V L-N avg - 03 Dec 2026 12:00 – 03 Dec 2026 14:00 (Pakistan Time)',
      );
      await expect(page.locator('.trends-chip')).toHaveCount(2);
      await expect(canvas(page)).toBeVisible();
    });

    test('powerTrendHref from/to: that window, kW by default', async ({ page }) => {
      await page.goto(url(powerTrendHref({ deviceIds: ['m02'], from: FROM, to: TO })));
      await expect(page.locator('.trends-cnt')).toHaveText('1 selected');
      await expect(page.locator('.g-sub')).toHaveText(
        'kW - 03 Dec 2026 12:36 – 03 Dec 2026 14:36 (Pakistan Time)',
      );
      await expect(page.locator('.trends-chip')).toHaveCount(1);
    });

    test('unknown meter is dropped with a note; junk parameters are ignored', async ({ page }) => {
      await page.goto(url('/trends/power?meters=m02,gone-9,m12&qty=zzz&at=nope'));
      await expect(page.locator('.trends-cnt')).toHaveText('1 selected');
      await expect(page.locator('.trends-warn')).toContainText(
        '2 meters from the link are no longer',
      );
      await expect(page.getByRole('combobox', { name: 'Quantity' })).toHaveValue('kw');
      await expect(page.getByRole('combobox', { name: 'Period' })).toHaveValue('last_24h');
    });

    test('trendsHref preset 7d: Energy by Meter opens on the last 7 days for those meters', async ({
      page,
    }) => {
      // Exactly the output of v1 trendsHref('e_act_del', ['m02', 'm04'], last_7d); the unit test legacyLinks in
      // model.test.ts pins these strings to the real builder (Playwright's ESM loader cannot import it here).
      const href = '/trends/energy?meters=m02%2Cm04&metric=e_act_del&preset=7d';
      await page.goto(url(href));
      await expect(page).toHaveURL(/\/trends\/energy-meter\?/);
      await expect(page.getByRole('combobox', { name: 'Period' })).toHaveValue('last_7d');
      await expect(page.locator('.trends-chip')).toHaveCount(2);
      await expect(page.locator('.trends-warn')).not.toContainText('left out');
      await expect(page.locator('.trends-warn button')).toHaveText('Show all meters');
      await expect(canvas(page)).toBeVisible();
    });

    test('trendsHref custom dates: a window of those production days (06:00); other metric is noted', async ({
      page,
    }) => {
      // trendsHref('e_react_del', ['m02'], custom 2026-11-24..2026-11-26), pinned in model.test.ts.
      const href =
        '/trends/energy?meters=m02&metric=e_react_del&preset=custom&from=2026-11-24&to=2026-11-26';
      await page.goto(url(href));
      await expect(page.getByRole('combobox', { name: 'Period' })).toHaveValue('window');
      await expect(page.locator('.g-sub')).toContainText(
        '24 Nov 2026 06:00 – 27 Nov 2026 06:00 (Pakistan Time)',
      );
      await expect(page.locator('.trends-warn')).toContainText('Only active energy');
      await expect(page.locator('.trends-chip')).toHaveCount(1);
    });
  });
});
