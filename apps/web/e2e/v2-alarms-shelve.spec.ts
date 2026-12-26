import AxeBuilder from '@axe-core/playwright';
import { freezeMockupClock } from './support/clock';
import { expect, test, type Page } from './support/test';

/**
 * B2.6b: shelve and unshelve on the v2 Alarms pages (mockup demo data, mock build, clock frozen). A shelved alarm
 * leaves Active and the counts (AD-B3), shows under the "Shelved (N)" chip with its time left and is unshelved in
 * the drawer. The note is required. A viewer sees Shelve disabled with the reason. axe at 1366 and 390 px.
 */
test.use({ ui: 'v2' });
test.beforeEach(async ({ page }) => {
  await freezeMockupClock(page);
});

const Q = 'ui=v2&fixture=mockup';
const rows = (page: Page) => page.locator('.alarms-tbl tbody tr[data-id]');
const rowOf = (page: Page, text: string) => page.locator('tr', { hasText: text });
const MSG = 'Voltage L-N low (phase B)';

/** The H, M and L figures of the Active page's summary line. */
const summary = (page: Page) =>
  page
    .locator('#content .alarms-bar .alarms-pri')
    .evaluateAll((els) => els.map((e) => Number(/\d+/.exec(e.textContent ?? '')?.[0])));
const total = async (page: Page) => (await summary(page)).reduce((a, b) => a + b, 0);

async function shelveVia(page: Page, text: string, note: string) {
  await rowOf(page, text)
    .getByRole('button', { name: /^More actions for/ })
    .click();
  await page.getByRole('menuitem', { name: /^Shelve/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Shelve alarm' });
  await dlg.getByLabel('Note (required)').fill(note);
  await dlg.getByRole('button', { name: 'Shelve', exact: true }).click();
}

test.describe('shelve', () => {
  test('an operator shelves for 30 min with a note, finds it under the chip and unshelves it', async ({
    page,
  }) => {
    await page.goto(`/alarms/active?${Q}&mockRole=operator`);
    await expect(rows(page)).toHaveCount(6);
    await expect(page.getByRole('button', { name: /^Shelved \(/ })).toHaveCount(0);
    const before = await total(page);

    await rowRequiresNote(page);
    await shelveVia(page, MSG, 'meter being serviced');
    await expect(page.locator('.alarms-toast')).toContainText('Shelved');
    await expect(rows(page)).toHaveCount(5);
    await expect(rowOf(page, MSG)).toHaveCount(0);
    expect(await total(page)).toBe(before - 1);

    const chip = page.getByRole('button', { name: 'Shelved (1)' });
    await expect(chip).toHaveAttribute('aria-pressed', 'false');
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(rows(page)).toHaveCount(1);
    await expect(rowOf(page, MSG)).toContainText('30 min left');

    await rowOf(page, MSG).getByRole('button', { name: MSG, exact: true }).click();
    const drawer = page.getByRole('dialog', { name: /^Alarm / });
    await expect(drawer).toContainText('meter being serviced');
    await drawer.getByRole('button', { name: 'Unshelve' }).click();
    await expect(page.locator('.alarms-toast')).toContainText('Unshelved');
    await page.getByRole('button', { name: 'Shelved (0)' }).click();
    await expect(rows(page)).toHaveCount(6);
    await expect(page.getByRole('button', { name: /^Shelved \(/ })).toHaveCount(0);
    expect(await total(page)).toBe(before);
  });

  test('the note is required', async ({ page }) => {
    await page.goto(`/alarms/active?${Q}&mockRole=operator`);
    await expect(rows(page)).toHaveCount(6);
    await rowRequiresNote(page);
  });

  test('a viewer sees Shelve disabled with the reason, in the menu and the drawer', async ({
    page,
  }) => {
    await page.goto(`/alarms/active?${Q}&mockRole=viewer`);
    await expect(rows(page)).toHaveCount(6);
    await rowOf(page, MSG)
      .getByRole('button', { name: /^More actions for/ })
      .click();
    const item = page.getByRole('menuitem', { name: /^Shelve/ });
    await expect(item).toHaveAttribute('aria-disabled', 'true');
    await expect(item).toContainText('Operators can shelve alarms');
    await item.click({ force: true });
    await expect(page.getByRole('dialog', { name: 'Shelve alarm' })).toHaveCount(0);
    await page.keyboard.press('Escape');

    await rowOf(page, MSG).getByRole('button', { name: MSG, exact: true }).click();
    const b = page.getByRole('dialog', { name: /^Alarm / }).getByRole('button', { name: 'Shelve' });
    await expect(b).toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByRole('dialog', { name: /^Alarm / })).toContainText(
      'Operators can shelve alarms',
    );
  });

  for (const [w, h] of [
    [1366, 768],
    [390, 844],
  ] as const) {
    test(`no axe violations with the menu, the dialog, a shelved row and the drawer at ${w}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`/alarms/active?${Q}&mockRole=operator`);
      await expect(rows(page)).toHaveCount(6);
      const axe = async (include: string, label: string) => {
        const res = await new AxeBuilder({ page }).include(include).analyze();
        expect(
          res.violations.map(
            (v) =>
              `${v.id}: ${v.nodes.map((n) => n.target + ' ' + n.any.map((c) => c.message).join(';')).join(' | ')}`,
          ),
          `axe ${label} at ${w}px`,
        ).toEqual([]);
      };
      await rowOf(page, MSG)
        .getByRole('button', { name: /^More actions for/ })
        .click();
      await axe('.gadget', 'row menu');
      await page.getByRole('menuitem', { name: /^Shelve/ }).click();
      await axe('[role="dialog"]', 'shelve dialog');
      const dlg = page.getByRole('dialog', { name: 'Shelve alarm' });
      await dlg.getByRole('button', { name: 'Shelve', exact: true }).click();
      await expect(dlg.getByRole('alert')).toBeVisible();
      await axe('[role="dialog"]', 'note error');
      await dlg.getByLabel('Note (required)').fill('axe run');
      await dlg.getByRole('button', { name: 'Shelve', exact: true }).click();
      await expect(rows(page)).toHaveCount(5);
      await page.getByRole('button', { name: 'Shelved (1)' }).click();
      await expect(rowOf(page, MSG)).toContainText('30 min left');
      await axe('.gadget', 'shelved row and chip');
      await rowOf(page, MSG).getByRole('button', { name: MSG, exact: true }).click();
      await axe('.alarms-drawer', 'shelved drawer');
    });
  }
});

test('a message that stays and a short one do not cover each other at 390 px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/alarms/active?${Q}&mockRole=operator`);
  await expect(rows(page)).toHaveCount(6);
  await shelveVia(page, MSG, 'meter being serviced');
  const chip = page.getByRole('button', { name: 'Shelved (1)' });
  await chip.click();
  // the mock reads its own failure hook at load only, so the unshelve is refused here
  await page.evaluate(() => {
    const real = window.fetch.bind(window);
    window.fetch = async (input, init) =>
      init?.method === 'DELETE'
        ? new Response('{"message":"refused"}', { status: 409 })
        : real(input, init);
  });
  await rowOf(page, MSG)
    .getByRole('button', { name: /^More actions for/ })
    .click();
  await page.getByRole('menuitem', { name: /^Unshelve/ }).click();
  const stays = page.locator('.alarms-toast-stays');
  await expect(stays).toContainText('Could not unshelve');
  await chip.click();
  const other = rows(page)
    .first()
    .getByRole('button', { name: /^More actions for/ });
  await other.click();
  await page.getByRole('menuitem', { name: /^Shelve/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Shelve alarm' });
  await dlg.getByLabel('Note (required)').fill('a second one');
  await dlg.getByRole('button', { name: 'Shelve', exact: true }).click();
  const short = page.locator('.alarms-toast[role="status"]');
  await expect(short).toContainText('Shelved');
  const a = (await stays.boundingBox())!;
  const b = (await short.boundingBox())!;
  expect(a.y + a.height).toBeLessThanOrEqual(b.y);
});

/** An empty note is refused with a message and nothing is sent; the dialog stays for the real one. */
async function rowRequiresNote(page: Page) {
  await rowOf(page, MSG)
    .getByRole('button', { name: /^More actions for/ })
    .click();
  await page.getByRole('menuitem', { name: /^Shelve/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Shelve alarm' });
  await expect(dlg.getByLabel('Shelve for')).toHaveValue('30');
  await dlg.getByRole('button', { name: 'Shelve', exact: true }).click();
  await expect(dlg.getByRole('alert')).toContainText('A note is required');
  await expect(rows(page)).toHaveCount(6);
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toHaveCount(0);
}
