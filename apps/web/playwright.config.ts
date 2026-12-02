import { defineConfig, devices } from '@playwright/test';

/**
 * Browser e2e + QA harness (A20). Chromium only.
 *
 * Runs against a `--mode mock` build served by `vite preview` (deterministic simulated API, see
 * src/shared/api/mock).
 *
 *   pnpm --filter @qtech-ems/web e2e   plain specs (blocking in CI)
 */
const port = 4173;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './e2e',
  outputDir: './e2e/test-results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0, // flakes are root-caused, never retried
  workers: process.env.CI ? 2 : undefined,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never', outputFolder: './e2e/playwright-report' }]]
    : [['list']],
  use: {
    baseURL,
    trace: 'retain-on-failure',
    // Deterministic rendering: fixed locale/timezone matching the site timezone.
    locale: 'en-GB',
    timezoneId: 'Asia/Karachi',
  },
  projects: [
    {
      name: 'e2e',
      testIgnore: /qa\/.*/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: {
    command: `pnpm exec vite build --mode mock --outDir dist-mock && pnpm exec vite preview --mode mock --outDir dist-mock --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 240_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
