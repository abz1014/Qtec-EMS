import AxeBuilder from '@axe-core/playwright';
import { freezeMockupClock } from './support/clock';
import { expect, test } from './support/test';

/**
 * Incidents (B2.3, DEV-032): the Alarm library item, the card list with paging, and the timeline with its
 * table, group by source, bar click and drawer. The default data is the mockup alarms grouped by the mock
 * correlator; `?mockAlloff=1` adds the five-meter "all off" (the mock of `emssim alloff`) so the page can be checked
 * with a multi-device incident (the mock grouping itself is unit tested).
 */
const Q = 'ui=v2&fixture=mockup';
const OFF = `${Q}&mockAlloff=1`;
const OFF_ID = 'inc-alloff-1';

test.describe('incidents v2', () => {
  test.beforeEach(async ({ page }) => {
    await freezeMockupClock(page);
  });

  test('the Alarm library lists Incidents and opens the list', async ({ page }) => {
    await page.goto(`/alarms/active?${Q}`);
    await page.locator('#library .lib-row', { hasText: 'Incidents' }).click();
    await expect(page).toHaveURL(/\/alarms\/incidents/);
    await expect(page.getByRole('heading', { level: 1, name: 'Incidents' })).toBeAttached();
    await expect(page.locator('.inc-card').first()).toBeVisible();
  });

  test('cards show the facts, newest first, with paging', async ({ page }) => {
    await page.goto(`/alarms/incidents?${Q}`);
    const cards = page.locator('.inc-card');
    await expect(cards.first()).toBeVisible();
    expect(await cards.count()).toBeGreaterThan(1);
    const first = cards.first();
    await expect(first).toContainText(/\d+ meters?/);
    await expect(first).toContainText(/Started /);
    await expect(first).toContainText(/Duration /);
    await expect(first).toContainText(/priority/);
    await expect(page.getByText(/Page 1:/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Previous' })).toBeDisabled();
    const firstTitle = await first.innerText();
    // The fixture alarms group into more than ten incidents, so a second page always exists.
    const next = page.getByRole('button', { name: 'Next' });
    await expect(next).toBeEnabled();
    await next.click();
    await expect(page.getByText(/Page 2:/)).toBeVisible();
    await expect(cards.first()).not.toHaveText(firstTitle);
    await page.getByRole('button', { name: 'Previous' }).click();
    await expect(page.getByText(/Page 1:/)).toBeVisible();
  });

  test('an all-off of five meters is one highlighted card; its timeline has 5 rows and opens the drawer', async ({
    page,
  }) => {
    await page.goto(`/alarms/incidents?${OFF}`);
    const card = page.locator('.inc-card.multi');
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('5 meters');
    await expect(card).toContainText('Multi-device');
    await expect(card).toHaveClass(/multi/);
    await card.getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(`/alarms/incidents/${OFF_ID}`));
    await expect(page.locator('.inc-chart canvas').first()).toBeVisible();
    await expect(page.locator('.inc-tbl tbody tr')).toHaveCount(5);

    // Group by source: rows regroup under their areas.
    const group = page.getByRole('button', { name: 'Group by source' });
    await expect(group).toHaveAttribute('aria-pressed', 'false');
    await group.click();
    await expect(group).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.inc-tbl .alarms-grp')).toHaveCount(2);
    await group.click();

    // Clicking a bar (the first row, near the right end of the open bar) opens that alarm's drawer.
    const box = (await page.locator('.inc-chart canvas').first().boundingBox())!;
    await page.mouse.click(box.x + box.width - 60, box.y + 10 + 15);
    const drawer = page.getByRole('dialog', { name: /No response from meter/ });
    await expect(drawer).toBeVisible();
    await drawer.getByRole('button', { name: 'Close alarm details' }).click();
    await expect(drawer).toHaveCount(0);
  });

  test('keyboard: table rows open the drawer and Escape closes it', async ({ page }) => {
    await page.goto(`/alarms/incidents/${OFF_ID}?${OFF}`);
    const msg = page.locator('.inc-tbl .alarms-msgbtn').nth(2);
    await msg.focus();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', { name: /No response from meter/ });
    await expect(drawer).toBeVisible();
    // On the incident's own page the link would point here, so it is hidden.
    await expect(drawer.getByRole('link', { name: 'Show incident' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await expect(msg).toBeFocused();
  });

  test('the incident drawer acknowledges for an operator and is disabled for a viewer', async ({
    page,
  }) => {
    await page.goto(`/alarms/incidents/${OFF_ID}?${OFF}&mockRole=operator`);
    await page.locator('.inc-tbl .alarms-msgbtn').first().click();
    const ack = page.getByRole('dialog', { name: /No response from meter/ }).getByRole('button', {
      name: 'Acknowledge',
    });
    await expect(ack).toBeVisible();
    await expect(ack).not.toHaveAttribute('aria-disabled', 'true');
    await ack.click();
    await expect(page.getByRole('dialog', { name: 'Acknowledge alarm' })).toBeVisible();

    await page.goto(`/alarms/incidents/${OFF_ID}?${OFF}&mockRole=viewer`);
    await page.locator('.inc-tbl .alarms-msgbtn').first().click();
    const off = page.getByRole('dialog', { name: /No response from meter/ }).getByRole('button', {
      name: 'Acknowledge',
    });
    await expect(off).toHaveAttribute('aria-disabled', 'true');
    await expect(off).toHaveAttribute('title', 'Operators can acknowledge alarms');
  });

  test('the drawer of a fixture alarm links to its incident', async ({ page }) => {
    await page.goto(`/alarms/active?${Q}`);
    await page.locator('.alarms-tbl tbody tr[data-id]').first().getByRole('button').first().click();
    const link = page.getByRole('link', { name: 'Show incident' });
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(/\/alarms\/incidents\/inc-/);
    await expect(page.locator('.inc-tbl tbody tr').first()).toBeVisible();
  });

  for (const [w, h] of [
    [1366, 768],
    [390, 844],
  ] as const) {
    test(`no axe violations on the list and the timeline at ${w}px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      for (const path of ['/alarms/incidents', `/alarms/incidents/${OFF_ID}`]) {
        await page.goto(`${path}?${OFF}`);
        await expect(page.locator('.inc-card, .inc-tbl tbody tr').first()).toBeVisible();
        const res = await new AxeBuilder({ page }).include('.gadget').analyze();
        expect(res.violations, JSON.stringify(res.violations, null, 1)).toEqual([]);
      }
    });
  }
});
