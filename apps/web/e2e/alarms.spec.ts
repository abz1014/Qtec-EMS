import { expect, test, type Page } from './support/test';
import { settle, watchPage } from './support/watch';

// Screen deleted in Wave 4: stays on the legacy UI until then.
test.use({ ui: 'v1' });

/**
 * W5: alarms-lite. Pushing a mock meter's voltage below 207 V raises a High alarm within 15 s, the header
 * counter goes up, the operator acknowledges it, and it clears when the voltage is restored. Runs in both
 * themes at desktop and phone width.
 */
const VIEWPORTS = [
  { name: '1440', width: 1440, height: 900 },
  { name: '390', width: 390, height: 844 },
] as const;

/** High alarms the header reports: the counter group on desktop, the status chip on a phone. */
async function highCount(page: Page, phone: boolean): Promise<number> {
  const label = phone
    ? await page
        .locator('button[aria-controls="mobile-nav"][aria-label*="show status"]')
        .getAttribute('aria-label')
    : await page
        .locator('a[title="Active alarms by priority"], a[title="No active alarms"]')
        .first()
        .innerText();
  return Number(
    /(\d+) High|High\s+(\d+)/
      .exec(label ?? '')
      ?.slice(1)
      .find(Boolean) ?? 0,
  );
}

for (const theme of ['light', 'dark'] as const) {
  for (const vp of VIEWPORTS) {
    test(`alarm raise, acknowledge and clear (${theme}, ${vp.name})`, async ({ page }) => {
      test.setTimeout(120_000);
      const phone = vp.width < 768;
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.addInitScript((t) => localStorage.setItem('qtech-theme', t), theme);
      const seen = watchPage(page);
      await page.goto('/alarms/active');
      await page.locator('main#main').waitFor();
      await settle(page);
      await expect(page.getByRole('heading', { level: 1, name: 'Active alarms' })).toBeVisible();

      // sub-navigation next to Events
      const nav = page.getByRole('navigation', { name: 'Alarms' });
      for (const l of ['Active alarms', 'Alarm history', 'Events'])
        await expect(nav.getByRole('link', { name: l })).toBeVisible();

      // the offline Workshop is already a communication-loss alarm; the counter starts there
      const before = await highCount(page, phone);
      expect(before).toBeGreaterThanOrEqual(1);
      const list = page.getByRole('list', { name: 'Active alarms' });
      await expect(list.getByText('Communication lost')).toBeVisible();

      // raise: push Main Incomer's voltage below 207 V
      await page.getByRole('button', { name: 'Push voltage below 207 V' }).click();
      const under = list
        .locator('li', { hasText: 'Undervoltage' })
        .filter({ hasText: 'Main Incomer' });
      await expect(under).toBeVisible({ timeout: 15_000 });
      await expect(under).toHaveAttribute('data-priority', 'high');
      await expect(under).toContainText('below the 207.0 V limit');
      await expect.poll(() => highCount(page, phone), { timeout: 8_000 }).toBe(before + 1);

      // acknowledge with a note
      await under.getByRole('button', { name: /Acknowledge Undervoltage on Main Incomer/ }).click();
      await under.getByLabel(/Note for Undervoltage/).fill('Checking the incoming supply');
      await under.getByRole('button', { name: 'Confirm' }).click();
      await expect(under).toContainText('Acknowledged by');
      await expect(under).toContainText('Checking the incoming supply');

      // trend link carries the time of the alarm
      await expect(under.getByRole('link', { name: 'View trend' })).toHaveAttribute(
        'href',
        /trend=v_ln_avg&at=/,
      );

      // no horizontal overflow of the page
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);

      // restore: clears within the clear delay
      await page.getByRole('button', { name: 'Restore voltage' }).click();
      await expect(list.locator('li', { hasText: 'Undervoltage' })).toHaveCount(0, {
        timeout: 25_000,
      });
      await expect.poll(() => highCount(page, phone), { timeout: 8_000 }).toBe(before);

      // history shows it cleared and acknowledged
      await nav.getByRole('link', { name: 'Alarm history' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Alarm history' })).toBeVisible();
      const row = page
        .getByRole('list', { name: 'Alarm history' })
        .locator('li', { hasText: 'Undervoltage' })
        .filter({ hasText: 'Checking the incoming supply' });
      await expect(row).toBeVisible();
      await expect(row).toHaveAttribute('data-state', 'cleared');
      await expect(row).toContainText('Cleared');

      expect(seen.consoleEntries.filter((e) => e.kind !== 'console-warning')).toEqual([]);
    });
  }
}

test('a viewer cannot acknowledge or edit rules and is told why', async ({ page }) => {
  const seen = watchPage(page);
  await page.goto('/alarms/active?mockRole=viewer');
  await page.locator('main#main').waitFor();
  await settle(page);
  const ack = page.getByRole('button', { name: /Acknowledge Communication lost on Workshop/ });
  await expect(ack).toHaveAttribute('aria-disabled', 'true');
  await ack.focus();
  await expect(page.getByRole('tooltip')).toContainText('Operators can acknowledge alarms');

  await page.goto('/setup/alarms?mockRole=viewer');
  await page.locator('main#main').waitFor();
  await settle(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Alarm rules' })).toBeVisible();
  await expect(page.getByText('You can read the rules but not edit them.')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Save rule: Phase voltage/ })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  expect(seen.consoleEntries.filter((e) => e.kind !== 'console-warning')).toEqual([]);
});

test('an engineer changes a rule: a wider voltage band stops the alarm', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/setup/alarms');
  await page.locator('main#main').waitFor();
  await settle(page);
  const card = page.getByRole('region', { name: 'Phase voltage rule, Whole site' });
  await card.getByLabel(/Allowed deviation/).fill('20');
  await card.getByRole('button', { name: /^Save rule: Phase voltage/ }).click();
  await expect(card.getByText('Saved.')).toBeVisible();

  // 200 V is inside 184..276 V now, so the fault raises nothing
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Alarms' })
    .click();
  await page.getByRole('button', { name: 'Push voltage below 207 V' }).click();
  await page.waitForTimeout(9_000);
  await expect(
    page.getByRole('list', { name: 'Active alarms' }).getByText('Undervoltage'),
  ).toHaveCount(0);
});

test('the device page header shows its active alarm count', async ({ page }) => {
  await page.goto('/diagrams/devices/mtr-13');
  await page.locator('main#main').waitFor();
  await settle(page);
  await expect(page.locator('header').filter({ hasText: 'Meter ID' })).toContainText(
    '1 active alarm',
  );
  await page.goto('/diagrams/devices/mtr-10');
  await settle(page);
  await expect(page.locator('header').filter({ hasText: 'Meter ID' })).toContainText(
    /No active alarms|active alarm/,
  );
});

test('?mockFault=undervoltage:mtr-10 raises an alarm from the URL, even through the "/" redirect and a reload', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto('/?mockFault=undervoltage:mtr-10'); // "/" redirects and drops the query string
  await page.locator('main#main').waitFor();
  await page.reload(); // the fault is kept for this tab
  await page.goto('/alarms/active');
  const list = page.getByRole('list', { name: 'Active alarms' });
  await expect(
    list.locator('li', { hasText: 'Undervoltage' }).filter({ hasText: 'Main Incomer' }),
  ).toBeVisible({ timeout: 30_000 });
});
