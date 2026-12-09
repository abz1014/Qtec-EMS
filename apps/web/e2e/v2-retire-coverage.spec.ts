import { expect, test, type Page } from './support/test';
import { freezeMockupClock } from './support/clock';
import { settle, watchPage } from './support/watch';

/**
 * X4.2: the v2 port of the v1 behaviours that survive Wave 4 (see docs/redesign/retire-coverage.md, which maps every v1
 * test to its v2 test). Every test runs the redesign on the default mock site (not the fixture), so the meter ids are
 * the ones the v1 specs used.
 *
 * Two tests keep the ticking clock of ./support/test instead of freezeMockupClock: the mock alarm engine raises an alarm
 * only after its "raise after" delay has passed on the page clock, and a frozen clock never gets there.
 */
test.use({ ui: 'v2' });

const alarmRows = (page: Page) => page.locator('.alarms-tbl tbody tr[data-id]');
const REASON = 'Operators can acknowledge alarms';

test.describe('roles', () => {
  test.beforeEach(async ({ page }) => {
    await freezeMockupClock(page);
  });

  test('a viewer cannot acknowledge or edit rules and is told why', async ({ page }) => {
    const seen = watchPage(page);
    await page.goto('/alarms/active?mockRole=viewer');
    const ack = page.getByRole('button', { name: /^Acknowledge .*mtr-13/ });
    await expect(ack).toHaveAttribute('aria-disabled', 'true');
    await expect(ack).toHaveAttribute('title', REASON);
    await expect(ack).toHaveAccessibleDescription(REASON);

    await page.goto('/setup/alarms?mockRole=viewer');
    await expect(page.getByRole('heading', { level: 1, name: 'Alarm rules' })).toBeVisible();
    await expect(page.getByText('You can read the rules but not edit them.')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Save rule: Phase voltage/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await settle(page);
    expect(seen.consoleEntries.filter((e) => e.kind !== 'console-warning')).toEqual([]);
  });
});

test.describe('alarm engine (ticking clock)', () => {
  test('?mockFault=undervoltage:mtr-10 raises an alarm from the URL, even through the "/" redirect and a reload', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/?mockFault=undervoltage:mtr-10'); // "/" redirects and drops the query string
    await expect(page.getByTestId('shell-v2')).toBeVisible();
    await page.reload(); // the fault is kept for this tab
    await page.goto('/alarms/active');
    await expect(
      alarmRows(page).filter({ hasText: 'Voltage (L-N)' }).filter({ hasText: 'mtr-10' }),
    ).toBeVisible({ timeout: 40_000 });
  });

  test('an engineer widens the voltage band: the alarm that would have been raised never is', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/setup/alarms');
    const card = page.getByRole('region', { name: 'Phase voltage rule, Whole site' });
    await card.getByLabel(/Allowed deviation/).fill('20');
    await card.getByRole('button', { name: /^Save rule: Phase voltage/ }).click();
    await expect(card.getByText('Saved.')).toBeVisible();

    // 194 V is inside 184..276 V now. Go to the alarms in the app (the mock keeps the rule in this page) and push the fault.
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Alarms' })
      .click();
    await expect(alarmRows(page).filter({ hasText: 'mtr-13' })).toBeVisible();
    await page.evaluate(() =>
      (
        window as unknown as { __qtecMock: { setFault(id: string, f: string): void } }
      ).__qtecMock.setFault('mtr-10', 'undervoltage'),
    );
    await page.waitForTimeout(25_000);
    await expect(alarmRows(page).filter({ hasText: 'Voltage (L-N)' })).toHaveCount(0);
  });
});

test.describe('library', () => {
  test.beforeEach(async ({ page }) => {
    await freezeMockupClock(page);
  });

  test('copy a dashboard, edit it, reload: the change persists; an operator cannot share a view', async ({
    page,
  }) => {
    const seen = watchPage(page);
    await page.goto('/dashboards/plant-energy/summary');
    await page.getByRole('button', { name: 'More actions for Plant Summary' }).click();
    await page.getByRole('menuitem', { name: 'Copy to My Dashboards' }).click();
    await expect(page).toHaveURL(/\/dashboards\/my\/[^/?]+/);
    await expect(page.locator('.pl-private .pl-chip')).toHaveText('Private');
    const original = (await page.locator('.gadget .g-title').first().textContent())!;
    await page.getByRole('button', { name: 'Gadget menu' }).first().click();
    await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    await page.getByRole('button', { name: `Edit ${original}` }).click();
    await page.getByLabel('Title').fill('Edited gadget');
    await page.getByRole('button', { name: 'Apply' }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).not.toHaveURL(/edit=1/);
    await expect(page.locator('.gadget .g-title').first()).toHaveText('Edited gadget');
    await page.reload();
    await expect(page.locator('.gadget .g-title').first()).toHaveText('Edited gadget');

    // Shared is not on offer to an operator (the alarm view dialog shows it disabled).
    await page.goto('/alarms/active?mockRole=operator');
    await page.getByRole('button', { name: 'Save view' }).click();
    const dlg = page.getByRole('dialog', { name: 'Save view' });
    await expect(dlg.getByRole('radio', { name: 'Everyone on this site' })).toBeDisabled();
    expect(seen.consoleEntries.filter((e) => e.kind !== 'console-warning')).toEqual([]);
  });
});

test.describe('one meter, one state', () => {
  test.beforeEach(async ({ page }) => {
    await freezeMockupClock(page);
  });

  test('a retired meter is listed but not counted on the meter list', async ({ page }) => {
    await page.goto('/diagrams/meter-list');
    await expect(page.getByText('3 active meters')).toBeVisible();
    const retired = page.getByText('Retired meters (not counted)');
    await expect(retired).toBeVisible();
    await expect(page.getByText('Old Chiller')).toBeVisible();
  });

  test('Workshop reads the same on the status table, communications, alarms and system events', async ({
    page,
  }) => {
    const seen = watchPage(page);
    const observe = async () => {
      const out: Record<string, string> = {};
      await page.goto('/dashboards/plant-energy/status');
      const row = page.getByRole('row', { name: /Workshop/ });
      await expect(row).toHaveClass(/offline/);
      out.status = (await row.innerText()).replace(/\s+/g, ' ');
      await page.goto('/diagrams/comms');
      const node = page.locator('text.dg-t', { hasText: 'Unit 13 · last seen' });
      await expect(node).toBeVisible();
      out.comms = (await node.textContent()) ?? '';
      await page.goto('/alarms/active');
      const alarm = alarmRows(page).filter({ hasText: 'mtr-13' });
      await expect(alarm).toContainText('Communication loss');
      out.alarm = (await alarm.innerText()).replace(/\s+/g, ' ');
      await page.goto('/alarms/events');
      const ev = page.getByText('Communication failed: mtr-13');
      await expect(ev).toBeVisible();
      out.event = await ev.locator('xpath=ancestor::*[self::li or self::tr][1]').innerText();
      return out;
    };
    const a = await observe();
    // one instant: 06:55 on every surface, and never "never connected"
    for (const k of ['status', 'comms', 'alarm', 'event'] as const)
      expect(a[k], k).toContain('06:55');
    for (const t of Object.values(a)) expect(t).not.toMatch(/never connected/i);
    // stable across a reload (the old mock moved by a minute each time)
    await page.reload();
    expect(await observe()).toEqual(a);
    expect(seen.consoleEntries.filter((e) => e.kind !== 'console-warning')).toEqual([]);
  });

  test('/dev/sources renders the sources picker and resolves a selection', async ({ page }) => {
    const seen = watchPage(page);
    await page.goto('/dev/sources');
    const tree = page.getByRole('tree', { name: 'Sources' });
    await expect(tree).toBeVisible();
    await expect(tree.getByRole('treeitem', { name: 'Demo Plant' })).toBeVisible();
    await expect(tree.getByRole('treeitem', { name: /^Unassigned/ })).toBeVisible();
    await tree.getByRole('treeitem', { name: /^Production/ }).click();
    await expect(page.getByText('sum of 1 meter')).toBeVisible();
    expect(seen.consoleEntries).toEqual([]);
  });
  test('an empty hierarchy and a missing emission factor are explicit states, never zeros', async ({
    page,
  }) => {
    await page.goto('/diagrams/one-line?hierarchy=empty');
    await expect(page.getByText('No hierarchy configured.')).toBeVisible();
    await page.goto('/diagrams/meter-list?hierarchy=empty');
    await expect(page.getByText('0 active meters')).toBeVisible();
    await expect(page.getByText('No meters are assigned to the hierarchy yet.')).toBeVisible();
    await page.goto('/dashboards/plant-energy/summary?ef=off');
    await expect(page.getByText('Emission factor not set')).toBeVisible();
    await expect(page.getByText('Grid factor 0.45 kg/kWh')).toHaveCount(0);
  });
});
