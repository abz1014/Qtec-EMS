import { freezeMockupClock } from './support/clock';
import { expect, test, type Page } from './support/test';
import { settle } from './support/watch';

// X3Q exit rule: zero failed requests, and an aborted request counts as failed. The mock answers inside the page,
// so the browser never reports an abort; this spec wraps `fetch` and records every API request whose
// AbortSignal fires (what the browser would show as net::ERR_ABORTED), and counts the requests still pending.
async function watchAborts(page: Page) {
  await page.addInitScript(() => {
    let inner: typeof fetch = window.fetch;
    const aborted: string[] = ((window as unknown as { __aborted: string[] }).__aborted = []);
    const w = window as unknown as { __pending: number };
    w.__pending = 0;
    const wrapped = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!/\/api\/v1\//.test(url)) return inner(input, init);
      init?.signal?.addEventListener('abort', () => aborted.push(url));
      w.__pending++;
      const done = () => void w.__pending--;
      const p = wrapped2(input, init);
      p.then(done, done);
      return p;
    };
    const wrapped2 = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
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
const aborted = async (page: Page, only?: RegExp) =>
  (await page.evaluate(() => (window as unknown as { __aborted: string[] }).__aborted)).filter(
    (u) => !only || only.test(u),
  );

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
  expect(await aborted(page, /\/api\/v1\/(alarms|incidents)/)).toEqual([]);
});

// X3Q-P4-01: moving from one dashboard to the next aborted one to three requests. Every system dashboard numbers its
// gadgets g1, g2, ..., and the card was keyed by that id alone, so the page kept the previous dashboard's cards (and
// their period) for one render: the new gadget asked for the old period's data and abandoned that request in the
// next render. The sweep leaves each page only when nothing is pending, so any abort is the navigation's own.
// (Annual and Last 30 days are left out: the mock answers their 24 monthly demand reads so slowly that the
// sweep would wait a minute for them. Their gadgets are the same cards.)
const SWEEPS: Record<string, string[]> = {
  'plant-energy': [
    'status',
    'summary',
    'cost',
    'ranking',
    'heatmaps',
    'sankey',
    'status',
    'summary',
  ],
  operations: ['live', 'pq', 'balance', 'health', 'live'],
};
for (const [width, height] of [
  [1366, 768],
  [1920, 1080],
] as const) {
  for (const [folder, items] of Object.entries(SWEEPS)) {
    test(`dashboard to dashboard in ${folder} aborts no request at ${width}x${height}`, async ({
      page,
    }) => {
      test.setTimeout(150_000);
      await page.setViewportSize({ width, height });
      const quiet = () =>
        page.waitForFunction(
          () => (window as unknown as { __pending: number }).__pending === 0,
          null,
          { timeout: 60_000 },
        );
      await page.goto(`/dashboards/${folder}/${items[0]}`);
      await settle(page);
      await quiet();
      const seen: string[] = [];
      for (const item of items.slice(1)) {
        await quiet();
        await page.locator(`a[href="/dashboards/${folder}/${item}"]`).first().click();
        await expect(page).toHaveURL(new RegExp(`/dashboards/${folder}/${item}$`));
        await settle(page);
        await quiet();
        seen.push(...(await aborted(page)).map((u) => `${item}: ${u}`));
        await page.evaluate(
          () => ((window as unknown as { __aborted: string[] }).__aborted.length = 0),
        );
      }
      expect(seen).toEqual([]);
    });
  }
}
