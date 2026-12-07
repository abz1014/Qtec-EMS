import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { freezeMockupClock } from './support/clock';

// G1: the redesign one-line diagram (fixture mode: the mockup's plant, deterministic live values).
const PAGE = '/diagrams/one-line?fixture=mockup&ui=v2';
const TWO = `${PAGE}&fixtureTransformers=2`;

test.describe('v2 one-line diagram', () => {
  test.beforeEach(async ({ page }) => {
    await freezeMockupClock(page);
  });

  test.afterEach(async ({ page }) => {
    // the two-transformer switch is remembered for the tab: clear it
    await page.evaluate(() => sessionStorage.clear()).catch(() => undefined);
  });

  test('draws the plant: utility, transformer, incomer, area buses and live kW', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const svg = page.getByRole('group', { name: 'One-line diagram' });
    await expect(svg).toBeVisible();
    await expect(page.getByTestId('dg-supply-utility')).toContainText('Utility 11 kV');
    await expect(page.getByTestId('dg-transformer-xfmr')).toBeVisible();
    await expect(page.getByTestId('dg-temp')).toHaveText(/\d+ °C/);
    // retired meter (m12) is not drawn; the 11 live meters are
    await expect(svg.locator('.dg-meter[data-device]')).toHaveCount(11);
    await expect(svg.locator('.dg-meter[data-device="m12"]')).toHaveCount(0);
    await expect(page.locator('[data-testid^="dg-kw-"]').first()).toHaveText(/^\d[\d,]*\.\d kW$/);
    // an offline meter shows a dash, an area with online meters shows a voltage
    await expect(page.locator('.dg-meter.off')).toHaveCount(1);
    await expect(page.locator('[data-testid^="dg-gv-"]').first()).toHaveText(/^\d+\.\d V$/);
    // no horizontal page scroll with the library open
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('clicking a meter opens its device page', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const meter = page.locator('.dg-meter[data-device]').nth(3);
    const id = await meter.getAttribute('data-device');
    await meter.locator('.dg-hit').click();
    await expect(page).toHaveURL(new RegExp(`/diagrams/device/${id}`));
  });

  test('hover shows the meter readings; Enter on a focused meter opens it', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const meter = page.locator('.dg-meter[data-device]:not(.off)').nth(2);
    await meter.locator('.dg-hit').hover();
    const tip = page.getByRole('tooltip');
    await expect(tip).toContainText('Voltage L-L');
    await expect(tip).toContainText('Click to open device page');
    const id = await meter.getAttribute('data-device');
    await meter.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/diagrams/device/${id}`));
  });

  test('the voltage alarm navigator steps through the alarms', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const nav = page.getByTestId('dg-nav');
    await expect(nav).toContainText('(Most Recent)');
    await page.getByRole('button', { name: 'Older voltage alarm' }).click();
    await expect(nav).toContainText(/Alarm 2 of \d+/);
  });

  test('two transformers draw two branches', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(TWO);
    await expect(page.getByTestId('dg-transformer-xfmr')).toBeVisible();
    await expect(page.getByTestId('dg-transformer-xfmr2')).toBeVisible();
    await expect(page.getByTestId('dg-supply-utility')).toHaveCount(1);
    await expect(page.locator('.dg-meter[data-device]')).toHaveCount(11);
  });

  for (const [w, h] of [
    [1366, 768],
    [390, 844],
  ] as const) {
    test(`has no axe violations at ${w}px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(PAGE);
      await expect(page.getByRole('group', { name: 'One-line diagram' })).toBeVisible();
      const res = await new AxeBuilder({ page })
        .include('.dg-ref')
        .disableRules(['color-contrast'])
        .analyze();
      expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
      // contrast is checked on the whole card too (SVG text included)
      const contrast = await new AxeBuilder({ page })
        .include('.dg-ref')
        .withRules(['color-contrast'])
        .analyze();
      expect(contrast.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
    });
  }
});
