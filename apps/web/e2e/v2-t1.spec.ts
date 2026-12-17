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
    await expect(page.locator('.g-sub')).toContainText('02 Dec 2026 00:00');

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

  test('site, then preset, then one more parameter, then another range', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/new'));
    await expect(page.getByRole('heading', { level: 1, name: 'New trend' })).toBeVisible();
    // Level 1: the site is selected on a bare link; level 2 lists the site presets.
    await expect(page.getByRole('heading', { level: 2, name: 'Site presets' })).toBeVisible();
    await page.getByRole('button', { name: 'Site Load', exact: true }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Site Load' })).toBeVisible();
    await expect(page).toHaveURL(/\/trends\/site-load/);
    await expect(canvas(page)).toBeVisible();
    await expect(page.locator('.trends-chip')).toHaveCount(1);
    // Level 3: add Frequency from the meter's own tags; kW and Hz are two axes, each labelled by unit.
    const params = page.getByRole('group', { name: 'Parameters' });
    await params.getByText('Frequency', { exact: true }).first().click();
    await params.getByRole('checkbox', { name: /Frequency/ }).click();
    await expect(page.locator('.trends-chip')).toHaveCount(2);
    await expect(page).toHaveURL(/t=p_total%2Cfreq/);
    await expect(page.getByText(/Custom: parameters changed from the preset/)).toBeVisible();
    // The range.
    await page.getByRole('combobox', { name: 'Period' }).selectOption('last_7d');
    await expect(page).toHaveURL(/r=last_7d/);
    await expect(page.locator('.g-sub')).toContainText('27 Nov 2026');
    await expect(canvas(page)).toBeVisible();
    // The same link reproduces the view after a reload.
    await page.reload();
    await expect(page.getByRole('combobox', { name: 'Period' })).toHaveValue('last_7d');
    await expect(page.locator('.trends-chip')).toHaveCount(2);
    // CSV of what is drawn.
    const dl = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).click();
    expect((await dl).suggestedFilename()).toMatch(/\.csv$/);
  });

  test('meter, then preset: Voltages L-N ticks the three phases', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/new?n=m02'));
    await expect(page.getByRole('heading', { level: 2, name: 'Meter presets' })).toBeVisible();
    await expect(
      page.getByRole('button', {
        name: /^(Load \(kW\)|Voltages L-L|Current per Phase|PF & Reactive|Demand|Energy|Power Quality|Frequency|Voltages L-N)$/,
      }),
    ).toHaveCount(9);
    await page.getByRole('button', { name: 'Voltages L-N', exact: true }).click();
    await expect(page).toHaveURL(/p=v-ln/);
    await expect(page.getByRole('heading', { level: 2, name: 'Voltages L-N' })).toBeVisible();
    await expect(page.locator('.trends-chip')).toHaveCount(3);
    await expect(canvas(page)).toBeVisible();
  });

  test('picking a meter in the tree: the tree has search, health dots and a Retired filter', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/new'));
    const tree = page.getByRole('tree', { name: 'Meters' });
    await expect(tree.getByRole('treeitem', { name: /Main Incomer.*Online/ })).toBeVisible();
    await tree.getByRole('treeitem', { name: /Main Incomer/ }).click();
    await expect(page).toHaveURL(/n=m01/);
    await expect(page.getByRole('heading', { level: 2, name: 'Meter presets' })).toBeVisible();
    await page.getByRole('searchbox', { name: 'Search meters' }).fill('Area A');
    await expect(tree.getByRole('treeitem', { name: /Area A/ }).first()).toBeVisible();
    await page.getByRole('checkbox', { name: 'Retired' }).click();
    await expect(page).toHaveURL(/retired=1/);
  });

  test('more than 8 series: the first 8 are drawn and the page says so', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/new?n=m02,m03,m04&p=v-ln'));
    await expect(page.getByText(/Showing the first 8 of 9 series/)).toBeVisible();
    await expect(page.locator('.trends-chip')).toHaveCount(8);
    await expect(canvas(page)).toBeVisible();
  });

  test('energy with 10 meters keeps the same cap, says so, and Save stays available', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    const ids = ['m01', 'm02', 'm03', 'm04', 'm05', 'm06', 'm07', 'm08', 'm09', 'm10'];
    await page.goto(url(`/trends/new?n=${ids.join(',')}&t=e_act_del`));
    await expect(page.getByText(/Showing the first 8 of 10 meters/)).toBeVisible();
    await expect(page.locator('.trends-chip')).toHaveCount(8);
    await expect(page.getByRole('button', { name: 'Save as trend' })).toBeEnabled();
  });

  test('Energy by Meter: Last 24 Hours sticks, also after a reload', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/energy-meter'));
    const period = page.getByRole('combobox', { name: 'Period' });
    await expect(period).toHaveValue('last_7d');
    await period.selectOption('last_24h');
    await expect(period).toHaveValue('last_24h');
    await expect(page).toHaveURL(/r=last_24h/);
    await page.reload();
    await expect(page.getByRole('combobox', { name: 'Period' })).toHaveValue('last_24h');
  });

  test('three different units: a clear message, nothing is drawn', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/new?n=m02&t=p_total,i_a,freq'));
    await expect(
      page.getByText(/Stacked charts, one panel per unit, come in Part 2/),
    ).toBeVisible();
    await expect(page.locator('#content canvas')).toHaveCount(0);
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
        const chartStep = page
          .getByRole('navigation', { name: 'Steps' })
          .getByRole('button', { name: '3 Chart' });
        // the explorer shows its steps on phones; the old viewer has none
        await page.getByRole('heading', { level: 1 }).waitFor();
        await page.waitForLoadState('networkidle');
        if (await chartStep.isVisible()) await chartStep.click();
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
      await expect(page).toHaveURL(/\/trends\/new\?/);
      await expect(page.getByRole('combobox', { name: 'Period' })).toHaveValue('window');
      await expect(page.locator('.g-sub')).toHaveText(
        '03 Dec 2026 12:00 – 03 Dec 2026 14:00 (Pakistan Time)',
      );
      // two meters, the L-N average voltage each
      await expect(page.locator('.trends-chip')).toHaveCount(2);
      await expect(page.locator('.trends-chip b').first()).toContainText('V');
      await expect(canvas(page)).toBeVisible();
    });

    test('powerTrendHref from/to: that window, kW by default', async ({ page }) => {
      await page.goto(url(powerTrendHref({ deviceIds: ['m02'], from: FROM, to: TO })));
      await expect(page.locator('.g-sub')).toHaveText(
        '03 Dec 2026 12:36 – 03 Dec 2026 14:36 (Pakistan Time)',
      );
      await expect(page.locator('.trends-chip')).toHaveCount(1);
      await expect(page.locator('.trends-chip b').first()).toContainText('kW');
    });

    test('unknown meter is dropped with a note; junk parameters are ignored', async ({ page }) => {
      await page.goto(url('/trends/power?meters=m02,gone-9,m12&qty=zzz&at=nope'));
      await expect(page.locator('.trends-chip')).toHaveCount(1);
      await expect(page.locator('.trends-warn')).toContainText(
        '2 meters from the link are no longer',
      );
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

    test('trendsHref custom dates: a window of those whole days; other metric is noted', async ({
      page,
    }) => {
      // trendsHref('e_react_del', ['m02'], custom 2026-11-24..2026-11-26), pinned in model.test.ts.
      const href =
        '/trends/energy?meters=m02&metric=e_react_del&preset=custom&from=2026-11-24&to=2026-11-26';
      await page.goto(url(href));
      await expect(page.getByRole('combobox', { name: 'Period' })).toHaveValue('window');
      await expect(page.locator('.g-sub')).toContainText(
        '24 Nov 2026 00:00 – 27 Nov 2026 00:00 (Pakistan Time)',
      );
      await expect(page.locator('.trends-warn')).toContainText('Only active energy');
      await expect(page.locator('.trends-chip')).toHaveCount(1);
    });
  });
});
