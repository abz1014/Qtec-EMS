import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { freezeMockupClock } from './support/clock';
import { powerTrendHref } from '../src/features/trends/link';

// The Trends screen (design D): one sentence of controls, a full-width chart and four numbers. Runs on the mockup
// demo site, whose data ends on 03 Dec 2026, so every test pins the browser clock there (support/clock.ts).
const FROM = Date.UTC(2026, 11, 3, 7, 36); // 12:36 PKT
const TO = Date.UTC(2026, 11, 3, 9, 36); // 14:36 PKT
const url = (path: string) => `${path}${path.includes('?') ? '&' : '?'}ui=v2&fixture=mockup`;

test.beforeEach(async ({ page }) => {
  await freezeMockupClock(page);
});

const canvas = (page: Page) => page.locator('.ts-chart canvas').first();
const sentence = (page: Page) => page.getByRole('group', { name: 'What the chart shows' });
const legend = (page: Page) => page.getByRole('list', { name: 'Series legend' }).locator('li');
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name });
const pick = (page: Page, dialog: string, name: RegExp) =>
  page.getByRole('dialog', { name: dialog }).getByRole('button', { name }).click();

test.describe('trends v2', () => {
  test('every trends route has the h1 of its title, a chart and no side panel', async ({
    page,
  }) => {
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
      await expect(canvas(page)).toBeVisible();
      await expect(page.locator('#library')).toBeHidden();
    }
  });

  test('the sentence: quantity, meter, period, four numbers and CSV', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/site-load'));
    await expect(sentence(page)).toContainText('Show');
    await expect(button(page, 'Show: Power')).toBeVisible();
    await expect(button(page, 'For: Whole site')).toBeVisible();
    await expect(button(page, 'Over: the last 24 hours')).toBeVisible();
    await expect(page.locator('.ts-stat dt')).toHaveText([
      'Now',
      'Highest',
      'Average',
      'Energy used',
    ]);
    await expect(page.locator('.ts-stat .v').first()).toContainText('kW');
    await expect(page.locator('.ts-range')).toHaveText(
      '02 Dec 2026 22:00 – 03 Dec 2026 21:16 (Pakistan Time)',
    );

    await button(page, 'For: Whole site').click();
    const forMenu = page.getByRole('dialog', { name: 'Meters and areas' });
    await expect(forMenu.getByRole('checkbox')).toHaveCount(0);
    await expect(forMenu.getByRole('button', { name: /Show retired meters/ })).toBeVisible();
    await forMenu
      .locator('.ts-mi', { has: page.locator('.ts-chip') })
      .first()
      .click();
    await expect(page).toHaveURL(/\/trends\/new\?.*for=dev/);

    await button(page, /^Over:/).click();
    await pick(page, 'Periods', /^Yesterday/);
    await expect(page.locator('.ts-live')).toHaveText('Historical');
    await expect(page.locator('.ts-range')).toContainText('02 Dec 2026 06:00');

    const dl = page.waitForEvent('download');
    await button(page, '⇩ CSV').click();
    expect((await dl).suggestedFilename()).toBe('new-yesterday.csv');

    // the URL holds the view: a reload shows the same sentence
    const at = page.url();
    await page.reload();
    await expect(button(page, 'Over: yesterday')).toBeVisible();
    expect(page.url()).toBe(at);
  });

  test('+ Compare, More options and the 2-unit limit', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/new'));
    await button(page, '+ Compare').click();
    await pick(page, 'Compare', /Another quantity/);
    await pick(page, 'Compare', /^Power factor/);
    await expect(legend(page)).toHaveCount(2);
    await button(page, '+ Compare').click();
    await pick(page, 'Compare', /Another quantity/);
    await expect(
      page.getByRole('dialog', { name: 'Compare' }).getByRole('button', { name: /^Voltage/ }),
    ).toBeDisabled();
    await expect(page.getByRole('dialog', { name: 'Compare' })).toContainText('room for 2 units');
    await page.keyboard.press('Escape');
    await button(page, 'Remove Power factor for Whole site').click();
    await expect(legend(page)).toHaveCount(1);

    await button(page, '+ Compare').click();
    await pick(page, 'Compare', /earlier period/);
    await pick(page, 'Compare', /A day earlier/);
    await expect(legend(page)).toHaveCount(2);
    await expect(page).toHaveURL(/ago=1d/);

    await button(page, 'More options').click();
    const phases = page.getByRole('checkbox', { name: 'Each phase separately (A, B, C)' });
    await phases.click();
    await expect(phases).toBeChecked();
    await expect(page).toHaveURL(/opt=phases/);
    await expect(legend(page)).toHaveCount(6);
  });

  test('energy used: bars, with each meter offered', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/energy-meter'));
    await expect(button(page, 'Show: Energy used')).toBeVisible();
    await expect(button(page, 'For: Each meter')).toBeVisible();
    await expect(canvas(page)).toBeVisible();
    expect(await legend(page).count()).toBeGreaterThan(1);
    await expect(page.locator('.ts-stat dt').first()).toHaveText('Energy used');
  });

  test('menus work from the keyboard', async ({ page }) => {
    await page.goto(url('/trends/site-load'));
    const show = button(page, 'Show: Power');
    await show.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Quantities' })).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(button(page, 'Show: Power factor')).toBeVisible();
    await button(page, /^For:/).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('searchbox', { name: 'Search a meter or area' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(button(page, /^For:/)).toBeFocused();
  });

  test('alarm window link applies from, to and the setpoint', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url(`/trends/site-voltage?from=${FROM}&to=${TO}&mark=253`));
    await expect(page.locator('.ts-range')).toHaveText(
      '03 Dec 2026 12:36 – 03 Dec 2026 14:36 (Pakistan Time)',
    );
    await expect(page.locator('.ts-live')).toHaveText('Historical');
    await expect(canvas(page)).toBeVisible();
    await button(page, /^Over:/).click();
    await expect(page.getByRole('dialog', { name: 'Periods' })).toContainText('Alarm window');
    await pick(page, 'Periods', /^Last 24 hours/);
    await expect(page.locator('.ts-range')).toContainText('02 Dec 2026 22:00');
  });

  test('bad values in a link are ignored; an unreadable link still shows the site', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    for (const q of [
      `from=abc&to=${TO}&mark=%3Cimg%20src%3Dx%3E`,
      `from=${TO}&to=${FROM}&mark=Infinity`,
    ]) {
      await page.goto(url(`/trends/site-voltage?${q}`));
      await expect(button(page, 'Over: the last 24 hours')).toBeVisible();
      await expect(canvas(page)).toBeVisible();
    }
    await page.goto(url('/trends/new?n=%3C%3E,nothing&p=zzz&t=%20'));
    await expect(button(page, 'For: Whole site')).toBeVisible();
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
        const check = async () => {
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
        };
        await check();
        await button(page, /^For:/).click();
        await check();
      });
    }
  }

  test('on a phone the numbers are 2 by 2 and the actions sit in one menu', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(url('/trends/site-load'));
    await expect(canvas(page)).toBeVisible();
    const tiles = await page.locator('.ts-stat').evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect();
        return [Math.round(r.x), Math.round(r.y)];
      }),
    );
    expect(new Set(tiles.map((t) => t[0])).size).toBe(2);
    expect(new Set(tiles.map((t) => t[1])).size).toBe(2);
    await button(page, 'More actions').click();
    const sheet = page.getByRole('dialog', { name: 'Chart actions' });
    await expect(sheet.getByRole('button', { name: '⇩ CSV' })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Save trend' })).toBeVisible();
    const box = (await sheet.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(390);
  });

  test.describe('legacy v1 links', () => {
    const AT = Date.UTC(2026, 11, 3, 8, 0); // 13:00 PKT

    test('powerTrendHref at: same meters, quantity and +/- 1 h window', async ({ page }) => {
      await page.goto(url(powerTrendHref({ deviceIds: ['m02', 'm04'], quantity: 'v', at: AT })));
      await expect(page).toHaveURL(/\/trends\/new\?meters=m02%2Cm04&qty=v&at=/);
      await expect(button(page, 'Show: Voltage')).toBeVisible();
      await expect(page.locator('.ts-range')).toHaveText(
        '03 Dec 2026 12:00 – 03 Dec 2026 14:00 (Pakistan Time)',
      );
      await expect(legend(page)).toHaveCount(2);
      await expect(canvas(page)).toBeVisible();
    });

    test('powerTrendHref from/to: that window, kW by default', async ({ page }) => {
      await page.goto(url(powerTrendHref({ deviceIds: ['m02'], from: FROM, to: TO })));
      await expect(button(page, 'Show: Power')).toBeVisible();
      await expect(page.locator('.ts-range')).toHaveText(
        '03 Dec 2026 12:36 – 03 Dec 2026 14:36 (Pakistan Time)',
      );
      await expect(legend(page)).toHaveCount(1);
    });

    test('unknown meter is dropped with a note; junk parameters are ignored', async ({ page }) => {
      await page.goto(url('/trends/power?meters=m02,gone-9&qty=zzz&at=nope'));
      await expect(page.locator('.ts-notes')).toContainText('no longer exists');
      await expect(legend(page)).toHaveCount(1);
      await expect(button(page, 'Show: Power')).toBeVisible();
      await expect(button(page, 'Over: the last 24 hours')).toBeVisible();
    });

    test('trendsHref preset 7d: Energy by Meter opens on the last 7 days for those meters', async ({
      page,
    }) => {
      // Exactly the output of v1 trendsHref('e_act_del', ['m02', 'm04'], last_7d); the unit test legacyLinks in
      // model.test.ts pins these strings to the real builder (Playwright's ESM loader cannot import it here).
      await page.goto(url('/trends/energy?meters=m02%2Cm04&metric=e_act_del&preset=7d'));
      await expect(page).toHaveURL(/\/trends\/energy-meter\?/);
      await expect(button(page, 'Over: the last 7 days')).toBeVisible();
      await expect(legend(page)).toHaveCount(2);
      await expect(page.locator('.ts-notes')).not.toContainText('left out');
      await expect(button(page, 'Show all meters')).toBeVisible();
      await expect(canvas(page)).toBeVisible();
    });

    test('trendsHref custom dates: a window of those whole days; other metric is noted', async ({
      page,
    }) => {
      // trendsHref('e_react_del', ['m02'], custom 2026-11-24..2026-11-26), pinned in model.test.ts.
      await page.goto(
        url(
          '/trends/energy?meters=m02&metric=e_react_del&preset=custom&from=2026-11-24&to=2026-11-26',
        ),
      );
      await expect(page.locator('.ts-range')).toContainText(
        '24 Nov 2026 00:00 – 27 Nov 2026 00:00 (Pakistan Time)',
      );
      await expect(page.locator('.ts-notes')).toContainText('Only active energy');
      await expect(legend(page)).toHaveCount(1);
    });
  });
});
