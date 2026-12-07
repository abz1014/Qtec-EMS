import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { freezeMockupClock } from './support/clock';
import { settle } from './support/watch';

// G3b: the Communications diagram (mockup shot 12). Fixture mode = the mockup's plant; plain mock = the engine's meters.
const FIX = '/diagrams/comms?fixture=mockup&ui=v2';
const MOCK = '/diagrams/comms?ui=v2';

const axe = async (page: import('@playwright/test').Page) =>
  (await new AxeBuilder({ page }).analyze()).violations;

test.describe('v2 communications diagram', () => {
  test('draws server, collector, connections and meters with typed lines and status icons', async ({
    page,
  }) => {
    await freezeMockupClock(page);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(FIX);
    await settle(page);
    const svg = page.getByRole('group', { name: 'Communications diagram' });
    await expect(svg).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Communications', level: 1 })).toBeAttached();
    // 11 active meters (the retired one is not listed), on two connections
    await expect(svg.locator('.cm-meter[data-device]')).toHaveCount(11);
    await expect(svg.locator('[data-testid^="comms-conn-"]')).toHaveCount(2);
    await expect(svg.locator('[data-testid^="comms-conn-"]').first()).toContainText('Modbus TCP');
    await expect(svg.locator('path[data-type="modbus_tcp"]').first()).toBeVisible();
    // status icons: a check on an online meter, "!" on an offline one, which is also hatched and worded
    const off = svg.locator('.cm-meter[data-status="offline"]');
    await expect(off).toHaveCount(1);
    await expect(off.locator('.dg-hatch')).toHaveCount(1);
    await expect(off.locator('.cm-ico.bad')).toHaveCount(1);
    await expect(off).toContainText('Offline');
    await expect(svg.locator('.cm-meter[data-status="ok"] .cm-ico.ok').first()).toBeVisible();
    // legend lists the states and the line types in use
    await expect(page.getByTestId('comms-legend')).toContainText('Offline (hatched)');
    await expect(page.getByTestId('comms-legend')).toContainText('Modbus TCP');
    // no horizontal page scroll with the library open
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    expect(await axe(page)).toEqual([]);
  });

  test('every meter node is focusable and opens its device page; Enter works too', async ({
    page,
  }) => {
    await freezeMockupClock(page);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(FIX);
    await settle(page);
    const nodes = page.locator('.cm-hit');
    const n = await nodes.count();
    expect(n).toBe(11);
    for (let i = 0; i < n; i++) {
      await expect(nodes.nth(i)).toHaveAttribute('tabindex', '0');
      await expect(nodes.nth(i)).toHaveAttribute('role', 'link');
    }
    const id = (await nodes.nth(2).getAttribute('data-testid'))!.replace('comms-link-', '');
    await nodes.nth(2).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/diagrams/device/${id}`));
    await page.goBack();
    await settle(page);
    const hit5 = page.locator('.cm-hit').nth(5);
    const id2 = (await hit5.getAttribute('data-testid'))!.replace('comms-link-', '');
    await hit5.click();
    await expect(page).toHaveURL(new RegExp(`/diagrams/device/${id2}`));
  });

  test('a meter that stops answering turns to "!" within 15 s', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(MOCK);
    const meter = page.locator('.cm-meter[data-device="mtr-10"]');
    await expect(meter).toHaveAttribute('data-status', /ok|attention/);
    await page.evaluate(() =>
      (
        window as unknown as { __qtecMock: { setOnline: (id: string, on: boolean) => void } }
      ).__qtecMock.setOnline('mtr-10', false),
    );
    await expect(meter).toHaveAttribute('data-status', 'offline', { timeout: 15_000 });
    await expect(meter.locator('.cm-ico.bad')).toHaveCount(1);
    await expect(meter.locator('.dg-hatch')).toHaveCount(1);
    await expect(meter).toContainText('Offline');
  });

  test('axe is clean at 1920', async ({ page }) => {
    await freezeMockupClock(page);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(FIX);
    await settle(page);
    await expect(page.getByTestId('comms-svg')).toBeVisible();
    expect(await axe(page)).toEqual([]);
  });

  test('under 768 px a role=tree replaces the diagram: keyboard, offline worded, axe clean', async ({
    page,
  }) => {
    await freezeMockupClock(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(FIX);
    await settle(page);
    const tree = page.getByRole('tree', { name: 'Communications' });
    await expect(tree).toBeVisible();
    await expect(page.getByTestId('comms-svg')).toHaveCount(0);
    await expect(tree.getByRole('treeitem')).toHaveCount(1 + 1 + 2 + 11);
    await expect(tree.locator('.cm-tree-item.off')).toHaveCount(1);
    await expect(tree.locator('.cm-tree-item.off')).toContainText('Offline');
    // one tab stop, arrows move, Enter opens a meter
    await tree.getByRole('treeitem').first().focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    const focused = page.locator('[role="treeitem"]:focus');
    await expect(focused).toHaveAttribute('data-tid', /^dev:/);
    const id = (await focused.getAttribute('data-tid'))!.slice(4);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/diagrams/device/${id}`));
    await page.goBack();
    await settle(page);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    expect(await axe(page)).toEqual([]);
  });
});
