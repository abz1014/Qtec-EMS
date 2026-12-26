import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from './support/test';
import { freezeMockupClock } from './support/clock';
import { settle, watchPage } from './support/watch';

/** A window taller than the screen scrolls inside the screen (Setup > Hierarchy > History with 50 entries). */
test.use({ ui: 'v2' });

const SCREENS = [
  { width: 1440, height: 900 },
  { width: 1366, height: 768 },
  { width: 390, height: 844 },
];

/** The mock keeps its revisions in the page: save the same tree until there are `count`. */
const saveRevisions = (page: Page, count: number) =>
  page.evaluate(async (wanted) => {
    for (;;) {
      const res = await fetch('/api/v1/hierarchy');
      const doc = (await res.json()) as { siteId: string; revision: number; nodes: unknown[] };
      if (doc.revision >= wanted) return doc.revision;
      const put = await fetch('/api/v1/hierarchy', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'If-Match': `"${doc.revision}"` },
        body: JSON.stringify({ siteId: doc.siteId, nodes: doc.nodes }),
      });
      if (!put.ok) throw new Error(`save ${put.status}`);
    }
  }, count);

for (const size of SCREENS) {
  test(`a long revision history can be used at ${size.width} x ${size.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await freezeMockupClock(page);
    const seen = watchPage(page);
    await page.goto('/setup/hierarchy');
    await settle(page);
    expect(await saveRevisions(page, 50)).toBe(50);

    const open = page.getByRole('button', { name: 'History' });
    await open.click();
    const dlg = page.getByRole('dialog', { name: 'Revision history' });
    const title = dlg.getByRole('heading', { name: 'Revision history' });
    const oldest = dlg.getByRole('button', { name: 'View revision 1', exact: true });
    const close = dlg.getByRole('button', { name: 'Close' });
    await expect(oldest).toBeAttached();

    const box = (await dlg.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(size.height);
    await expect(title).toBeInViewport();
    const axe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);

    // by wheel: down to the last entry and the closing button, then click it
    await dlg.hover();
    await page.mouse.wheel(0, 20_000);
    await expect(close).toBeInViewport({ ratio: 1 });
    await expect(oldest).toBeInViewport({ ratio: 1 });
    await oldest.click();
    await expect(dlg.getByText(/^Revision 1, saved by/)).toBeVisible();
    await dlg.getByRole('button', { name: 'Back to list' }).click();
    await close.click();

    // by keyboard: Shift+Tab from the first control goes to the end of the list, and focus is shown
    await open.click();
    await expect(dlg.getByRole('button', { name: 'View revision 50', exact: true })).toBeVisible();
    await dlg.getByRole('button', { name: 'View revision 50', exact: true }).focus();
    await page.keyboard.press('Shift+Tab');
    await expect(close).toBeFocused();
    await expect(close).toBeInViewport({ ratio: 1 });
    // the page still shows revision 1 as current (saved behind its back), so it has View only
    await page.keyboard.press('Shift+Tab');
    await expect(oldest).toBeFocused();
    await expect(oldest).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Enter');
    await expect(dlg.getByText(/^Revision 1, saved by/)).toBeVisible();
    await expect(title).toBeInViewport();
    expect(seen.consoleEntries).toEqual([]);
  });
}

test('a short window has no scrollbar of its own', async ({ page }) => {
  await freezeMockupClock(page);
  await page.goto('/setup/hierarchy');
  await settle(page);
  await page.getByRole('button', { name: 'History' }).click();
  const dlg = page.getByRole('dialog', { name: 'Revision history' });
  await expect(dlg.getByText('Revision 1', { exact: true })).toBeVisible();
  expect(await dlg.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  expect(await dlg.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

/** The controls of the window (and the texts of their labels) that the open tooltip lies on. */
const coveredByTooltip = (dlg: Locator) =>
  dlg.evaluate((el) => {
    const tip = el.querySelector('[role="tooltip"]:not([hidden])')!.getBoundingClientRect();
    const onTip = (r: DOMRect) =>
      r.left < tip.right && r.right > tip.left && r.top < tip.bottom && r.bottom > tip.top;
    const covered: string[] = [];
    el.querySelectorAll('button, input, select, textarea').forEach((c) => {
      if (onTip(c.getBoundingClientRect()))
        covered.push(c.getAttribute('aria-label') ?? (c.textContent || c.tagName));
    });
    el.querySelectorAll('label').forEach((label) => {
      // the words of the label, not its box: a label can be as wide as the window
      const words = document.createRange();
      words.selectNodeContents(label);
      if ([...words.getClientRects()].some(onTip)) covered.push(label.textContent ?? 'label');
    });
    return covered;
  });

// A reason tooltip in a window that fits must not give it scrollbars or be cut off.
for (const size of SCREENS) {
  for (const c of [
    { name: 'Edit user', role: 'admin' },
    { name: 'Save as', role: 'operator' },
  ]) {
    test(`the tooltip stays inside "${c.name}" at ${size.width} x ${size.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      await freezeMockupClock(page);
      await page.addInitScript((r) => sessionStorage.setItem('ems.mock.role', r), c.role);
      const dlg = page.getByRole('dialog');
      if (c.name === 'Edit user') {
        await page.goto('/setup/users');
        await settle(page);
        await page
          .getByRole('button', { name: /^Edit / })
          .first()
          .click();
        await dlg.getByRole('button', { name: 'Save' }).hover({ force: true });
      } else {
        // this window belongs to the v1 dashboards screen (the roll-back one)
        await page.addInitScript(() => sessionStorage.setItem('qtech-ui', 'v1'));
        await page.goto('/dashboards');
        await settle(page);
        await page.getByRole('button', { name: /^Save as/ }).click();
        await dlg.getByText('Shared (everyone on the site)').hover({ force: true });
      }
      const tip = dlg.getByRole('tooltip');
      await expect(tip).toBeVisible();
      expect(await coveredByTooltip(dlg)).toEqual([]);
      const [t, d] = [(await tip.boundingBox())!, (await dlg.boundingBox())!];
      expect(t.x).toBeGreaterThanOrEqual(d.x);
      expect(t.y).toBeGreaterThanOrEqual(d.y);
      expect(t.x + t.width).toBeLessThanOrEqual(d.x + d.width);
      expect(t.y + t.height).toBeLessThanOrEqual(d.y + d.height);
      expect(
        await dlg.evaluate((el) => [
          el.scrollWidth - el.clientWidth,
          el.scrollHeight - el.clientHeight,
        ]),
      ).toEqual([0, 0]);
    });
  }
}

for (const size of [SCREENS[0]!, SCREENS[2]!]) {
  test(`the Restore note in History covers no button at ${size.width} x ${size.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await freezeMockupClock(page);
    // a viewer may not restore; the revisions are saved as an admin first (the mock reads the role per request)
    await page.addInitScript(() => sessionStorage.setItem('ems.mock.role', 'viewer'));
    await page.goto('/setup/hierarchy');
    await settle(page);
    await page.evaluate(() => sessionStorage.setItem('ems.mock.role', 'admin'));
    await saveRevisions(page, 6);
    await page.evaluate(() => sessionStorage.setItem('ems.mock.role', 'viewer'));
    await page.getByRole('button', { name: 'History' }).click();
    const dlg = page.getByRole('dialog', { name: 'Revision history' });
    const restore = dlg.getByRole('button', { name: /^Restore revision/ });
    for (const i of [0, 2]) {
      await restore.nth(i).hover({ force: true });
      await expect(dlg.getByRole('tooltip')).toBeVisible();
      expect(await coveredByTooltip(dlg)).toEqual([]);
      expect(await dlg.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    }
  });
}

test('a name of 200 characters without a space wraps inside the window', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await freezeMockupClock(page);
  await page.addInitScript(() => sessionStorage.setItem('qtech-ui', 'v1'));
  await page.goto('/dashboards');
  await settle(page);
  const dlg = page.getByRole('dialog');
  await page.getByRole('button', { name: /^Save as/ }).click();
  await dlg.getByLabel('Name').fill('N'.repeat(200));
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(dlg).toBeHidden();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(dlg).toContainText('N'.repeat(200));
  expect(await dlg.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test('the gadget detail fills the whole phone screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await freezeMockupClock(page);
  await page.addInitScript(() => sessionStorage.setItem('qtech-ui', 'v1'));
  await page.goto('/dashboards');
  await settle(page);
  await page.getByRole('button', { name: 'Maximize Site load' }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  expect((await dlg.boundingBox())!.height).toBe(844);
});

test('the v2 gadget form grows with its content and only the background scrolls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 400 });
  await freezeMockupClock(page);
  await page.goto('/dashboards/plant-energy/summary');
  await page.getByRole('button', { name: 'More actions for Plant Summary' }).click();
  await page.getByRole('menuitem', { name: 'Copy to My Dashboards' }).click();
  await expect(page).toHaveURL(/\/dashboards\/my\/[^/?]+/);
  await page.getByRole('button', { name: 'Gadget menu' }).first().click();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await page.getByLabel('New gadget').selectOption('heatmap');
  await page.getByRole('button', { name: 'Add gadget' }).click();
  const dlg = page.getByRole('dialog', { name: 'Add gadget' });
  await expect(dlg.getByText('Sources', { exact: true })).toBeVisible();
  expect((await dlg.boundingBox())!.height).toBeGreaterThan(400);
  expect(
    await dlg.evaluate((el) => [
      getComputedStyle(el).overflowY,
      el.scrollHeight - el.clientHeight,
      el.scrollWidth - el.clientWidth,
    ]),
  ).toEqual(['visible', 0, 0]);
});
