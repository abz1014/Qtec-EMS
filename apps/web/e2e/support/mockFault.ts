import type { Page } from '@playwright/test';

/**
 * Loads `/?mockFault=<fault>:<meter>` and waits until the mock has really stored the fault for this tab.
 *
 * The app installs the mock after a dynamic import (main.tsx), which can finish after the page's `load` event.
 * `page.goto` alone may therefore return, and the next `page.goto` abort this page, before the fault was written to
 * sessionStorage ('ems.mock.faults'). The next page then runs with no fault and never raises the alarm. Under load
 * that made the alarm rows never appear.
 */
export async function gotoWithMockFault(
  page: Page,
  fault: 'undervoltage' | 'overvoltage',
  meterId: string,
): Promise<void> {
  await page.goto(`/?mockFault=${fault}:${meterId}`);
  await page
    .waitForFunction(
      ([id, f]) => {
        try {
          const kept = JSON.parse(sessionStorage.getItem('ems.mock.faults') ?? '{}') as Record<
            string,
            string
          >;
          return kept[id!] === f;
        } catch {
          return false;
        }
      },
      [meterId, fault] as const,
      { timeout: 15_000 },
    )
    .catch((e: unknown) => {
      throw new Error(`mock fault ${meterId}:${fault} was never stored`, { cause: e });
    });
}
