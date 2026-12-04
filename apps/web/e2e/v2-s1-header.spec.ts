import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// S1: the redesign header alarm counters (SSE fed with a 15 s poll fallback), phone chip and sound opt-in.
const PAGE = '/dashboards/plant-energy/summary?ui=v2';

test.describe('v2 header alarms', () => {
  for (const [w, h] of [
    [1366, 768],
    [390, 844],
  ] as const) {
    test(`alarm counters have no axe violations at ${w}px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(PAGE);
      await expect(page.locator('#topbar .tb-alarm-chip')).toHaveCount(1);
      // The alarm counters, phone chip and user button. Tab, health-pill and clock contrast belong to
      // shell.css (X2.0/P2 follow-up, see the PR).
      const res = await new AxeBuilder({ page })
        .include('#topbar .tb-alarms')
        .include('#topbar .tb-alarm-chip')
        .include('#topbar .tb-user')
        .analyze();
      expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
    });
  }

  test('each counter opens Active alarms filtered to its priority', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const high = page.locator('#topbar .tb-alarms .chip.p-H');
    await expect(high).toHaveAttribute('href', '/alarms/active?priority=high');
    await expect(page.locator('#topbar .tb-alarms .chip.p-M')).toHaveAttribute(
      'href',
      '/alarms/active?priority=medium',
    );
    await expect(page.locator('#topbar .tb-alarm-chip')).toBeHidden();
    await high.click();
    await expect(page).toHaveURL(/\/alarms\/active\?priority=high/);
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: /alarms/i })
        .first(),
    ).toBeAttached();
  });

  test('phone width shows one chip with the worst priority instead of three counters', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(PAGE);
    await expect(page.locator('#topbar .tb-alarms')).toBeHidden();
    const chip = page.getByTestId('alarm-chip-mobile');
    await expect(chip).toBeVisible();
    await expect(chip).toHaveText(/^(H|M|L) \d+$|^0$/);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow, 'horizontal scroll at 390 px').toBe(false);
  });

  test('sound is off until enabled in the user menu; mute toggle persists', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    await expect(page.getByRole('button', { name: 'Mute alarm sound' })).toHaveCount(0);
    await page.getByRole('button', { name: /^User menu/ }).click();
    await page.getByRole('menuitem', { name: 'Enable alarm sound' }).click();
    const mute = page.getByRole('button', { name: 'Mute alarm sound' });
    await expect(mute).toHaveAttribute('aria-pressed', 'false');
    await mute.click();
    await expect(mute).toHaveAttribute('aria-pressed', 'true');
    await page.reload();
    await expect(page.getByRole('button', { name: 'Mute alarm sound' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});
