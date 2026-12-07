import type { Page } from '@playwright/test';

/**
 * The one frozen "now" for every redesign (`?ui=v2`) and fixture-mode (`?fixture=mockup`) spec.
 *
 * The mockup fixture data ends on Thu 03 Dec 2026 and "now" is 21:16:29 PKT, as in the fidelity reference
 * shots. Without it the week, month and "N min ago" text depend on the day the suite runs (on a Monday, or after
 * the demo week, the period shown has no readings).
 */
export const MOCKUP_NOW = '2026-12-03T21:16:29+05:00';

/**
 * Freeze `Date.now()` and `new Date()` at MOCKUP_NOW for every page of this test. Call it before `page.goto`.
 *
 * It uses `setFixedTime`, not `clock.install`: the time stops but the timers keep running for real, so polling,
 * the live stream and debounces behave as in production. It also works on top of the `./support/test` fixture,
 * which already installs a clock (the later call wins).
 */
export async function freezeMockupClock(page: Page): Promise<void> {
  await page.clock.setFixedTime(MOCKUP_NOW);
}
