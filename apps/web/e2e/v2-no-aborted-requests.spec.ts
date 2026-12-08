import { freezeMockupClock } from './support/clock';
import { expect, test, type Page } from './support/test';

// X3Q exit rule: zero failed requests, and an aborted request counts as failed. The mock answers inside the page,
// so the browser never reports an abort; this spec wraps `fetch` and records every alarm request whose
// AbortSignal fires (what the browser would show as net::ERR_ABORTED).
async function watchAborts(page: Page) {
  await page.addInitScript(() => {
    let inner: typeof fetch = window.fetch;
    const aborted: string[] = ((window as unknown as { __aborted: string[] }).__aborted = []);
    const wrapped = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (/\/api\/v1\/(alarms|incidents)/.test(url))
        init?.signal?.addEventListener('abort', () => aborted.push(url));
      // Hold alarm list reads for 1.5 s (page.route cannot: the mock answers inside the page), so a request is
      // still in flight when Acknowledge or Save view is clicked. An abort during the hold rejects like fetch.
      if (/\/api\/v1\/alarms\?/.test(url) && /view=/.test(url)) {
        return new Promise<Response>((resolve, reject) => {
          const t = setTimeout(() => resolve(inner(input, init)), 1500);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            reject(new DOMException('aborted', 'AbortError'));
          });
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
}
const aborted = (page: Page) =>
  page.evaluate(() => (window as unknown as { __aborted: string[] }).__aborted);

test.beforeEach(async ({ page }) => {
  await freezeMockupClock(page);
  await watchAborts(page);
});

test('acknowledge and Save view abort no alarm request', async ({ page }) => {
  await page.goto('/alarms/active?ui=v2&fixture=mockup');
  const row = page.locator('.alarms-tbl tbody tr[data-id]').first();
  await row.getByRole('button', { name: /^Acknowledge/ }).click();
  await page
    .getByRole('dialog', { name: 'Acknowledge alarm' })
    .getByRole('button', { name: 'Acknowledge', exact: true })
    .click();
  await expect(page.locator('.alarms-toast')).toContainText('Acknowledged');

  await page.getByRole('button', { name: 'Save view' }).click();
  const dlg = page.getByRole('dialog', { name: 'Save view' });
  await dlg.getByRole('textbox', { name: 'View name' }).fill('No aborts');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/alarms\/views\//);
  await page.waitForTimeout(1500);
  expect(await aborted(page)).toEqual([]);
});
