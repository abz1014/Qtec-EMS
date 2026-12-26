import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './support/test';
import { freezeMockupClock } from './support/clock';
import { settle, watchPage } from './support/watch';

/** A window taller than the screen scrolls inside the screen (Setup > Hierarchy > History with 50 entries). */
test.use({ ui: 'v2' });

const SCREENS = [
  { width: 1440, height: 900 },
  { width: 1366, height: 768 },
  { width: 390, height: 844 },
];

/** The mock keeps its revisions in the page: save the same tree until there are 50. */
const saveFiftyRevisions = (page: Page) =>
  page.evaluate(async () => {
    for (;;) {
      const res = await fetch('/api/v1/hierarchy');
      const doc = (await res.json()) as { siteId: string; revision: number; nodes: unknown[] };
      if (doc.revision >= 50) return doc.revision;
      const put = await fetch('/api/v1/hierarchy', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'If-Match': `"${doc.revision}"` },
        body: JSON.stringify({ siteId: doc.siteId, nodes: doc.nodes }),
      });
      if (!put.ok) throw new Error(`save ${put.status}`);
    }
  });

for (const size of SCREENS) {
  test(`a long revision history can be used at ${size.width} x ${size.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await freezeMockupClock(page);
    const seen = watchPage(page);
    await page.goto('/setup/hierarchy');
    await settle(page);
    expect(await saveFiftyRevisions(page)).toBe(50);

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
