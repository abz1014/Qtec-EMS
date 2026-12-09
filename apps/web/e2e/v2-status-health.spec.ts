import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { freezeMockupClock } from './support/clock';

// B2.4s (DEV-014): the Status Table's Maximize detail adds each meter's communication-loss and stale-value alarm
// state to the mockup's table; the card itself is unchanged. Fixture mode = the mockup's demo plant.
const URL = '/dashboards/plant-energy/status?ui=v2&fixture=mockup';

test.describe('v2 status table system health', () => {
  test.beforeEach(async ({ page }) => {
    await freezeMockupClock(page);
  });

  for (const [w, h] of [
    [1366, 768],
    [390, 844],
  ] as const) {
    test(`maximized: comm and stale columns, no axe violations at ${w}px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(URL);
      const card = page.locator('.gadget', { has: page.locator('.pl-st') }).first();
      await expect(card.locator('.pl-st')).toBeVisible();
      // the card is the mockup's: no health columns
      await expect(card.getByRole('columnheader', { name: /Comm alarm/ })).toHaveCount(0);
      await card.getByRole('button', { name: 'Maximize' }).click();
      // the dialog repeats the table as plain data under the live one: assert on the live table
      const dialog = page.getByRole('dialog').locator('.pl-tbl');
      await expect(dialog.getByRole('columnheader', { name: /Sort by Comm alarm/ })).toBeVisible();
      await expect(dialog.getByRole('columnheader', { name: /Sort by Stale alarm/ })).toBeVisible();
      // every state is a word: a cell reads Open, Clear or a dash
      const cells = dialog.locator('td[data-k="comm"], td[data-k="stale"]');
      await expect(cells.first()).toHaveText(/^(Open|Clear|—)$/);
      // the fixture has an open communication-loss alarm: at least one meter reads Open, so dashes alone fail
      await expect(cells.filter({ hasText: /^Open$/ }).first()).toBeVisible();
      // the plain data table under it shows a dash, not a blank, for an unknown state
      const plain = page.getByRole('dialog').locator('.m-tbl tbody td');
      await expect(plain.filter({ hasText: /^$/ })).toHaveCount(0);
      const res = await new AxeBuilder({ page }).analyze();
      expect(
        res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
      ).toEqual([]);
    });
  }
});
