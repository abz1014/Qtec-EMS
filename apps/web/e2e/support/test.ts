import { test as base } from '@playwright/test';

/**
 * Deterministic clock for every e2e spec. The mock API is a pure function of "now" (src/shared/api/mock),
 * and the site day starts at 00:00 Asia/Karachi: early in that day "today" is legitimately empty or partial
 * (the Workshop meter only starts reporting after its fixed 06:55 PKT outage, so before then its energy today
 * is 0 and the UI correctly shows "—"). Tests that assert on today's numbers therefore must not depend on the
 * wall clock of the machine running them. Every page starts at a fixed PKT midday and the clock keeps ticking.
 *
 * E2E_NOW_ISO overrides the instant (used to prove time-of-day independence, e.g. 2026-12-14T19:30:00Z).
 */
export const E2E_NOW = new Date(process.env.E2E_NOW_ISO ?? '2026-12-15T07:00:00Z'); // 12:00 PKT

export const test = base.extend({
  page: async ({ page }, provide) => {
    await page.clock.install({ time: E2E_NOW });
    await provide(page);
  },
});

export { expect } from '@playwright/test';
export type { Page, Locator } from '@playwright/test';
