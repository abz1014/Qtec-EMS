import type { Page } from '@playwright/test';

export interface ConsoleEntry {
  kind: 'console-error' | 'console-warning' | 'page-error' | 'react-warning';
  text: string;
  location: string;
}
export interface NetworkEntry {
  kind: 'http-error' | 'request-failed';
  url: string;
  status: number | null;
  method: string;
  detail: string;
}

/** Start collecting console output and network failures for a page. Call before navigation. */
export function watchPage(page: Page) {
  const consoleEntries: ConsoleEntry[] = [];
  const networkEntries: NetworkEntry[] = [];

  page.on('console', (msg) => {
    const type = msg.type();
    if (type !== 'error' && type !== 'warning') return;
    const text = msg.text();
    const loc = msg.location();
    const location = loc.url ? `${loc.url}:${loc.lineNumber}` : '';
    // React development warnings arrive as console.error/warn ("Warning: ...", "Each child in a list ...").
    const react =
      /^Warning:|React will try to recreate|Each child in a list|act\(\.\.\.\)|validateDOMNesting/.test(
        text,
      );
    consoleEntries.push({
      kind: react ? 'react-warning' : type === 'error' ? 'console-error' : 'console-warning',
      text,
      location,
    });
  });
  page.on('pageerror', (err) => {
    consoleEntries.push({ kind: 'page-error', text: err.stack ?? err.message, location: '' });
  });
  page.on('response', (res) => {
    if (res.status() >= 400) {
      networkEntries.push({
        kind: 'http-error',
        url: res.url(),
        status: res.status(),
        method: res.request().method(),
        detail: res.statusText(),
      });
    }
  });
  page.on('requestfailed', (req) => {
    const detail = req.failure()?.errorText ?? 'failed';
    // Navigations/fetches cancelled by a following navigation are not application failures.
    if (/ERR_ABORTED|NS_BINDING_ABORTED/.test(detail)) return;
    networkEntries.push({
      kind: 'request-failed',
      url: req.url(),
      status: null,
      method: req.method(),
      detail,
    });
  });
  return { consoleEntries, networkEntries };
}

/**
 * Wait until the page has rendered its data: fonts ready, no skeleton placeholders, and the mock
 * live stream (opens after ~250 ms) has delivered its snapshot. Time-tolerant: never asserts on clock values.
 */
export async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page
    .waitForFunction(
      () => document.querySelectorAll('.q-skel, [aria-busy="true"]').length === 0,
      null,
      {
        timeout: 10_000,
      },
    )
    .catch(() => undefined);
  // mock latency is 120 ms, the mock SSE snapshot lands at ~250 ms and ECharts animates in after that.
  await page.waitForTimeout(900);
}
