import { expect, test } from '@playwright/test';

/** Legacy bookmarks (DOC-003 section 4). Device id for the first-meter redirect is the mock's first device. */
const CASES: [from: string, to: string][] = [
  ['/', '/dashboards'],
  ['/meters', '/diagrams/devices/mtr-10'],
  ['/diagrams', '/diagrams/devices/mtr-10'],
  ['/meters/mtr-11', '/diagrams/devices/mtr-11'],
  ['/meters/a%20b', '/diagrams/devices/a%20b'],
  ['/energy', '/trends/energy'],
  ['/events', '/alarms/events'],
  ['/trends', '/trends/energy'],
  ['/alarms', '/alarms/events'],
  ['/no/such/page', '/dashboards'],
];

for (const [from, to] of CASES) {
  test(`${from} -> ${to}`, async ({ page }) => {
    await page.goto(from);
    await expect(page).toHaveURL(new RegExp(`${to.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  });
}
