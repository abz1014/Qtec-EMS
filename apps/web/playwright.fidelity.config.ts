import { defineConfig, devices } from '@playwright/test';

/**
 * Fidelity gate: every config file in e2e/fidelity/routes/ is compared with the approved mockup (see tools/redesign and
 * e2e/fidelity/README.md). Separate from playwright.config.ts so the normal e2e suite and its shards are unaffected.
 *
 *   pnpm --filter @qtech-ems/web exec playwright test -c playwright.fidelity.config.ts --workers=1
 *
 * FIDELITY_PORT   app (vite preview of a --mode mock build), default 5304
 * FIDELITY_MOCKUP_PORT   static server for tools/redesign/mockup-snapshot, default 5305
 * FIDELITY_ROUTES   comma-separated config names to run (default: all); FIDELITY_OUT  report folder (default <repo>/fidelity-report)
 * FIDELITY_REUSE=1  reuse an app server you started yourself on FIDELITY_PORT
 */
process.env.FIDELITY_RUN = '1'; // e2e/fidelity.spec.ts is a no-op under the normal config
const port = Number(process.env.FIDELITY_PORT ?? 5304);

export default defineConfig({
  testDir: './e2e',
  testMatch: /fidelity\.spec\.ts/,
  outputDir: './e2e/test-results/fidelity',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 90_000,
  reporter: [['list']],
  use: { ...devices['Desktop Chrome'], baseURL: `http://127.0.0.1:${port}` },
  projects: [{ name: 'fidelity' }],
  webServer: {
    command: `pnpm exec vite build --mode mock --outDir dist-mock && pnpm exec vite preview --mode mock --outDir dist-mock --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: process.env.FIDELITY_REUSE === '1',
    timeout: 240_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
