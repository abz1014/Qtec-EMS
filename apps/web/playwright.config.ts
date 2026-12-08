import { defineConfig, devices } from '@playwright/test';

/**
 * Browser e2e + QA harness (A20). Chromium only.
 *
 * Runs against a `--mode mock` build served by `vite preview` (deterministic simulated API, see
 * src/shared/api/mock). Set QA_SERVER=dev to run against the Vite dev server instead: that is the only
 * way to see React development warnings, which a production build strips.
 *
 *   pnpm --filter @qtech-ems/web e2e   plain specs (blocking in CI)
 *   pnpm --filter @qtech-ems/web qa    @qa suite: routes x themes x viewports, writes e2e/qa-report/
 */
const dev = process.env.QA_SERVER === 'dev';
const live = process.env.QA_LIVE === '1';
// Each checkout gets its own default port (hash of its path). A fixed shared port let one worktree's run
// silently reuse another worktree's server (a different, older build), which showed up as intermittent
// failures in unrelated specs. E2E_PORT still overrides; a port that is already taken now fails loudly.
const pathHash = [...process.cwd()].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const port = Number(process.env.E2E_PORT ?? 4300 + (pathHash % 500) * 2 + (dev ? 1 : 0));
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './e2e',
  outputDir: './e2e/test-results',
  globalSetup: './e2e/qa/global-setup.ts',
  globalTeardown: './e2e/qa/global-teardown.ts',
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
      testIgnore: [/qa\/.*/, /consistency\.spec/], // the consistency suite has its own project and CI job
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'consistency',
      testMatch: /consistency\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'qa',
      testMatch: /qa\/.*\.spec\.ts/,
      grep: /@qa/,
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: live
      ? // Real-API run (scripts/run-qa-live.mjs): a normal (non-mock) build; `vite preview` proxies /api to
        // VITE_API_TARGET, the throwaway API that script started.
        `pnpm exec vite build --outDir dist-live && pnpm exec vite preview --outDir dist-live --host 127.0.0.1 --port ${port} --strictPort`
      : dev
        ? `pnpm exec vite --mode mock --host 127.0.0.1 --port ${port} --strictPort`
        : `pnpm exec vite build --mode mock --outDir dist-mock && pnpm exec vite preview --mode mock --outDir dist-mock --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    // Opt-in only (E2E_REUSE=1, for a server you started yourself): never adopt a stranger's server.
    reuseExistingServer: process.env.E2E_REUSE === '1',
    timeout: 240_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
