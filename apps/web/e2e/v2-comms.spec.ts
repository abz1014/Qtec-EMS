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
    const nodes = page.locator('a.cm-link');
    const n = await nodes.count();
    expect(n).toBe(11);
    for (let i = 0; i < n; i++) {
      await expect(nodes.nth(i)).toHaveAttribute('href', /^\/diagrams\/device\//);
    }
    const id = (await nodes.nth(2).getAttribute('data-testid'))!.replace('comms-link-', '');
    await nodes.nth(2).focus();
    // Space does not follow a link; Enter does
    await page.keyboard.press('Space');
    await expect(page).not.toHaveURL(/\/diagrams\/device\//);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/diagrams/device/${id}`));
    await page.goBack();
    await settle(page);
    const hit5 = page.locator('a.cm-link').nth(5);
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

  test('fallback grouping (type unknown, no endpoint): short tag, legend note, full name in the tree, axe clean', async ({
    page,
  }) => {
    await freezeMockupClock(page);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`${FIX}&mockTopology=fallback`);
    await settle(page);
    const svg = page.getByRole('group', { name: 'Communications diagram' });
    await expect(svg).toBeVisible();
    const conn = svg.locator('[data-testid^="comms-conn-"]').first();
    await expect(conn).toHaveAttribute('data-type', 'unknown');
    await expect(conn).toContainText('Type n/a');
    // the connection name is not squeezed out by the tag
    const room = Number(await conn.locator('svg').first().getAttribute('width'));
    expect(room).toBeGreaterThan(80);
    await expect(page.getByTestId('comms-note')).toContainText('does not report connection types');
    await expect(page.getByTestId('comms-legend')).toContainText('Type not reported');
    expect(await axe(page)).toEqual([]);

    await page.setViewportSize({ width: 390, height: 844 });
    const tree = page.getByRole('tree', { name: 'Communications' });
    await expect(tree).toBeVisible();
    const first = tree.locator('[data-tid^="conn:"]').first();
    await expect(first).toContainText('GW-1');
    await expect(first).toContainText('Type not reported');
    expect(await axe(page)).toEqual([]);
  });

  test('an alarm frame moves a meter count with no topology refetch', async ({ page }) => {
    // The first GET /topology is answered; every later one hangs (the mock answers inside the page, so
    // page.route cannot hold it). A count that changes after that can only have come from the alarm frame.
    await page.addInitScript(() => {
      const w = window as unknown as { __topo: number };
      w.__topo = 0; // topology reads answered so far
      let inner: typeof fetch = window.fetch;
      const wrapped: typeof fetch = (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (/\/api\/v1\/topology/.test(url)) {
          if (w.__topo > 0)
            return new Promise<Response>((_, reject) =>
              init?.signal?.addEventListener('abort', () =>
                reject(new DOMException('aborted', 'AbortError')),
              ),
            );
          return inner(input, init).then((r) => {
            w.__topo++;
            return r;
          });
        }
        return inner(input, init);
      };
      Object.defineProperty(window, 'fetch', {
        configurable: true,
        get: () => wrapped,
        set: (v: typeof fetch) => {
          inner = v;
        },
      });
    });
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(MOCK);
    const meter = page.locator('.cm-meter[data-device="mtr-10"]');
    await expect(meter).toHaveAttribute('data-status', /ok|attention/);
    await expect(meter).not.toContainText('alarm');
    await page.evaluate(() =>
      (
        window as unknown as { __qtecMock: { setFault: (id: string, f: string | null) => void } }
      ).__qtecMock.setFault('mtr-10', 'undervoltage'),
    );
    // raised after the rule's raise delay (5 s), then one frame; no topology read can deliver it
    await expect(meter).toContainText('1 alarm', { timeout: 25_000 });
    await expect(meter).toHaveAttribute('data-status', 'attention');
    await expect(page.getByTestId('comms-health')).toBeVisible();
  });

  test('System Health panel: states with icon and word, counters, counts and the id hint', async ({
    page,
  }) => {
    await freezeMockupClock(page);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(FIX);
    await settle(page);
    const panel = page.getByTestId('comms-health');
    await panel.scrollIntoViewIfNeeded();
    await expect(panel.getByRole('heading', { name: 'System health', level: 2 })).toBeVisible();
    for (const id of ['server', 'upstream', 'live', 'collector']) {
      const card = page.getByTestId(`health-${id}`);
      await expect(card).toBeVisible();
      await expect(card.locator('.cm-ico')).toHaveCount(1);
      await expect(card.locator('.hp-state')).toHaveText(/^(OK|Attention|Problem|Unknown)$/);
    }
    // the mockup plant has one offline meter: the collector needs attention and the meter is listed
    await expect(page.getByTestId('health-collector')).toContainText('Attention');
    await expect(page.getByTestId('health-offline').locator('li')).toHaveCount(1);
    await expect(page.getByTestId('health-writes-coalesced')).toContainText('Merged');
    await expect(page.getByTestId('health-comm-loss')).toContainText('Communication loss');
    await expect(page.getByTestId('health-stale')).toContainText('Stale values');
    await expect(page.getByTestId('health-hint')).toContainText('host name or an IP address');
    // counts only: no endpoint appears in the panel
    expect(await panel.innerText()).not.toMatch(/\d+\.\d+\.\d+\.\d+|:502/);
    expect(await axe(page)).toEqual([]);

    await page.setViewportSize({ width: 390, height: 844 });
    await panel.scrollIntoViewIfNeeded();
    await expect(panel).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    expect(await axe(page)).toEqual([]);
  });
});
