import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from './support/test';
import { settle, watchPage } from './support/watch';

// The legacy screens are deleted in Wave 4; until then this keeps the rollback path (flags back to false) covered.
test.use({ ui: 'v1' });

/**
 * W3: one meter state. Workshop (mtr-13, offline in the mock) must read the same on the header, Plant
 * Summary, Diagrams, the device page and Events/Logs: same state, same since-time, stable across reloads,
 * with the matching "Communication lost" event, and no energy for it where it was never measured.
 */
const SHOTS = 'D:/Qtec-EMS-wt/qa-shots/w3';
mkdirSync(SHOTS, { recursive: true });

const hhmm = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Karachi',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

const sinceOf = (text: string | null | undefined) =>
  /since (?:\d{2} \w{3} )?(\d{2}:\d{2})/.exec(text ?? '')?.[1];

async function go(page: Page, path: string) {
  await page.goto(path);
  await page.locator('main#main').waitFor();
  await settle(page);
}

/** What each page says about Workshop. */
async function observe(page: Page) {
  const out: Record<string, string | null> = {};

  await go(page, '/dashboards');
  out.headerOffline = await page
    .getByRole('status')
    .filter({ hasText: 'Offline meters' })
    .first()
    .textContent();
  const row = page
    .getByRole('article', { name: 'Meters online' })
    .locator('li', { hasText: 'Workshop' });
  await row.waitFor();
  out.dashboards = await row.textContent();
  await page.screenshot({ path: `${SHOTS}/status-dashboards.png`, fullPage: true });

  await go(page, '/diagrams?view=tree');
  const card = page.getByRole('link', { name: /Workshop/ }).first();
  await card.waitFor();
  out.diagrams = await card.textContent();
  await page.screenshot({ path: `${SHOTS}/status-diagrams.png`, fullPage: true });

  await go(page, '/diagrams/devices/mtr-13');
  const header = page.locator('header').filter({ hasText: 'Meter ID' });
  await expect(header).toContainText(/Comm fail since/);
  out.device = await header.textContent();
  await page.screenshot({ path: `${SHOTS}/status-device.png`, fullPage: true });

  await go(page, '/diagrams/devices/mtr-13?tab=logs');
  const logLost = page.getByRole('list', { name: 'Device events' }).locator('li', {
    hasText: 'Communication lost',
  });
  await expect(logLost).toHaveCount(1);
  out.logsIso = await logLost.locator('time').getAttribute('dateTime');
  await page.screenshot({ path: `${SHOTS}/status-device-logs.png`, fullPage: true });

  await go(page, '/alarms/events');
  const lost = page
    .locator('li', { hasText: 'Communication lost' })
    .filter({ hasText: 'Workshop' });
  await expect(lost).toHaveCount(1);
  out.eventsIso = await lost.locator('time').first().getAttribute('dateTime');
  await page.screenshot({ path: `${SHOTS}/status-events.png`, fullPage: true });
  return out;
}

test('Workshop reads the same on header, dashboards, diagrams, device page and events', async ({
  page,
}) => {
  const seen = watchPage(page);
  const a = await observe(page);

  expect(a.headerOffline).toMatch(/Offline meters\s*1/);
  expect(a.dashboards).toMatch(/Comm fail since/);
  expect(a.diagrams).toMatch(/Offline/);
  expect(a.diagrams).toMatch(/Comm fail since/);

  // the same instant on every page, and it is the Communication lost event's time
  const since = sinceOf(a.dashboards);
  expect(since).toBeTruthy();
  expect(sinceOf(a.diagrams)).toBe(since);
  expect(sinceOf(a.device)).toBe(since);
  expect(a.logsIso).toBe(a.eventsIso);
  expect(hhmm(a.eventsIso!)).toBe(since);

  // it never says "never connected" for a meter that has a since-time
  for (const t of [a.dashboards, a.diagrams, a.device]) expect(t).not.toMatch(/never connected/i);

  // stable across a reload (the old mock moved by a minute each time)
  await page.reload();
  const b = await observe(page);
  expect(sinceOf(b.dashboards)).toBe(since);
  expect(sinceOf(b.diagrams)).toBe(since);
  expect(sinceOf(b.device)).toBe(since);
  expect(b.eventsIso).toBe(a.eventsIso);

  expect(seen.consoleEntries.filter((e) => e.kind !== 'console-warning')).toEqual([]);
});
