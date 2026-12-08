import AxeBuilder from '@axe-core/playwright';
import { freezeMockupClock } from './support/clock';
import { expect, test, type Page } from './support/test';

/**
 * Alarms v2 (L1) on the mockup demo data (`?fixture=mockup`, mock build): the five pages, acknowledge with a
 * note, bulk acknowledge, the detail drawer and its trend link, and accessibility at 1366 and 390 px.
 * Counts follow AD-B3 (DEV-020): the fixture shows H3/M2/L3 although six alarms are active (2/2/2).
 */
const Q = 'ui=v2&fixture=mockup';
const card = (page: Page) => page.locator('.gadget');
const rows = (page: Page) => page.locator('.alarms-tbl tbody tr[data-id]');

test.describe('alarms v2', () => {
  test.beforeEach(async ({ page }) => {
    await freezeMockupClock(page);
  });

  test('Active lists the six active alarms with the AD-B3 summary', async ({ page }) => {
    await page.goto(`/alarms/active?${Q}`);
    await expect(
      card(page).getByRole('heading', { level: 2, name: 'Active Alarms' }),
    ).toBeVisible();
    await expect(rows(page)).toHaveCount(6);
    await expect(page.getByText('6 alarms')).toBeVisible();
    await expect(page.locator('#content').getByText('H 3', { exact: true })).toBeVisible();
    await expect(page.locator('#content').getByText('M 2', { exact: true })).toBeVisible();
    await expect(page.locator('#content').getByText('L 3', { exact: true })).toBeVisible();
    const first = rows(page).first();
    await expect(first).toContainText('Voltage L-N low (phase B)');
    await expect(first).toContainText('216.2 V vs 218.5 V');
    await expect(first).toContainText('Area B');
  });

  test('the AD-B3 summary survives the live stream opening (fixture counts, not engine counts)', async ({
    page,
  }) => {
    await page.goto(`/alarms/active?${Q}`);
    await expect(rows(page)).toHaveCount(6);
    // The mock stream opens after ~250 ms and its first frames used to replace the fixture counts.
    await page.waitForTimeout(3500);
    await expect(page.locator('#content').getByText('H 3', { exact: true })).toBeVisible();
    await expect(page.locator('#content').getByText('M 2', { exact: true })).toBeVisible();
    await expect(page.locator('#content').getByText('L 3', { exact: true })).toBeVisible();
  });

  test('acknowledge one alarm with a note, then everything shown at once', async ({ page }) => {
    await page.goto(`/alarms/active?${Q}`);
    await expect(rows(page)).toHaveCount(6);
    const row = page.locator('tr', { hasText: 'Voltage L-N low (phase B)' });
    await row.getByRole('button', { name: /^Acknowledge/ }).click();
    const dlg = page.getByRole('dialog', { name: 'Acknowledge alarm' });
    await dlg.getByLabel('Note (optional)').fill('Checked the feeder');
    await dlg.getByRole('button', { name: 'Acknowledge', exact: true }).click();
    await expect(page.locator('.alarms-toast')).toContainText('Acknowledged');
    await expect(row.getByRole('button', { name: /^Acknowledge/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Acknowledge all shown' }).click();
    await page
      .getByRole('dialog', { name: /Acknowledge 4 alarms/ })
      .getByRole('button', { name: 'Acknowledge', exact: true })
      .click();
    await expect(page.locator('.alarms-toast')).toContainText('4 alarms acknowledged');
    await expect(page.getByRole('button', { name: 'Acknowledge all shown' })).toBeDisabled();

    await page.goto(`/alarms/unacked?${Q}`);
    await expect(rows(page).filter({ hasText: 'Active' })).toHaveCount(0);
  });

  test('History "All available" asks for an explicit from and lists alarms older than 24 h', async ({
    page,
  }) => {
    await page.goto(`/alarms/history?${Q}`);
    await expect(rows(page).first()).toBeVisible();
    await page.getByLabel('Period').selectOption('last_24h');
    await expect(page.getByLabel('Period')).toHaveValue('last_24h');
    await expect.poll(async () => rows(page).count()).toBeGreaterThan(0);
    const n24 = await rows(page).count();
    // The mock answers like the API: `recent` without `from` is the last 24 h, so more rows prove `from` was sent.
    await page.getByLabel('Period').selectOption('all');
    await expect.poll(async () => rows(page).count()).toBeGreaterThan(n24);
  });

  test('the other four pages', async ({ page }) => {
    await page.goto(`/alarms/history?${Q}`);
    await expect(
      card(page).getByRole('heading', { level: 2, name: 'Alarm History' }),
    ).toBeVisible();
    await expect(page.getByLabel('Period')).toHaveValue('last_30d');
    await expect(rows(page).first()).toBeVisible();
    const n30 = await rows(page).count();
    await page.getByLabel('Period').selectOption('last_24h');
    await expect.poll(async () => rows(page).count()).toBeLessThan(n30);

    await page.goto(`/alarms/priority?${Q}`);
    await expect(page.locator('.alarms-tile')).toHaveCount(3);
    await expect(page.getByText('High priority - ')).toBeVisible();
    await expect(page.locator('.alarms-chartbox .chart')).toBeVisible();

    await page.goto(`/alarms/events?${Q}`);
    // every comm_loss alarm of the meter is listed now (not only the last 24 h), so there can be several
    await expect(page.getByText('Communication failed: Cooling Fan B3').first()).toBeVisible();
    await page.getByLabel('Event category').selectOption('Service');
    await expect(page.locator('.alarms-tl li')).not.toHaveCount(0);
  });

  test('the drawer shows the alarm and links to the trend window and the device', async ({
    page,
  }) => {
    await page.goto(`/alarms/active?${Q}`);
    await page
      .getByRole('button', { name: 'Demand above 90 % of contract MDI', exact: true })
      .click();
    const dlg = page.getByRole('dialog', { name: /Alarm Demand above 90/ });
    await expect(dlg.getByText('Picked up')).toBeVisible();
    await expect(dlg.getByRole('link', { name: 'Open device' })).toHaveAttribute(
      'href',
      '/diagrams/device/m01',
    );
    await dlg.getByRole('link', { name: 'Open trend' }).click();
    await expect(page).toHaveURL(
      /\/trends\/demand-mdi\?start=\d+&end=\d+&from=\d+&to=\d+&mark=990/,
    );
  });

  test('the drawer shows the mini trend around the alarm with its screen-reader summary', async ({
    page,
  }) => {
    await page.goto(`/alarms/active?${Q}`);
    await page
      .getByRole('button', { name: 'Demand above 90 % of contract MDI', exact: true })
      .click();
    const dlg = page.getByRole('dialog', { name: /Alarm Demand above 90/ });
    const sec = dlg.getByRole('region', { name: 'Trend around the alarm' });
    await expect(sec.getByRole('heading', { name: /30 min around the alarm/ })).toBeVisible();
    // The chart is a canvas: its meaning is the aria-label (window, setpoint, band).
    const chart = sec.getByRole('img');
    await expect(chart).toHaveAttribute('aria-label', /setpoint 990\.0 kW/);
    await expect(chart).toHaveAttribute('aria-label', /alarm active since/);
    await expect(chart.locator('canvas')).toBeVisible();
    for (const [w, h] of [
      [1366, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await expect(chart.locator('canvas')).toBeVisible();
      const res = await new AxeBuilder({ page }).include('.alarms-drawer').analyze();
      expect(
        res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`),
        `axe at ${w}px`,
      ).toEqual([]);
    }
    // Keyboard: Escape closes the drawer from inside the section.
    await dlg.press('Escape');
    await expect(dlg).toHaveCount(0);
  });

  test('the live dot says "polling" while the stream is down', async ({ page }) => {
    await page.goto(`/alarms/active?${Q}`);
    const dot = page.locator('.alarms-live');
    await expect(dot).toBeVisible();
    // Whichever state the stream is in, the dot's text agrees with its colour.
    await expect
      .poll(async () => {
        const on = await dot.evaluate((e) => e.classList.contains('on'));
        const title = (await dot.getAttribute('title')) ?? '';
        const label = (await dot.getAttribute('aria-label')) ?? '';
        return on
          ? title === 'Updates arrive live' && label === 'Live updates'
          : /^Polling every 15 s/.test(title) && label === 'Polling every 15 seconds';
      })
      .toBe(true);
  });

  for (const [w, h] of [
    [1366, 768],
    [390, 844],
  ] as const) {
    test(`no axe violations on the five pages at ${w}px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      for (const p of ['active', 'unacked', 'history', 'priority', 'events']) {
        await page.goto(`/alarms/${p}?${Q}`);
        await expect(card(page).locator('h2')).toBeVisible();
        await expect(page.locator('.alarms-scroll [aria-busy="true"]')).toHaveCount(0);
        const res = await new AxeBuilder({ page }).include('.gadget').analyze();
        expect(
          res.violations.map((v) => `${p}: ${v.id}: ${v.nodes.length}`),
          p,
        ).toEqual([]);
      }
    });
  }

  test('no horizontal page scroll at 1366x768 with the library open', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`/alarms/active?${Q}`);
    await expect(rows(page)).toHaveCount(6);
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(over).toBeLessThanOrEqual(0);
  });
});
