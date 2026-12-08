import { chromium, type FullConfig } from '@playwright/test';
import { seedQaLibrary } from '../support/qaLibrary';
import { ROUTES, V2_ROUTES } from '../support/routes';

/**
 * Against the Vite dev server the first page load triggers dependency optimisation and a full reload, which
 * would randomly break whichever test runs first. Visit every route once before the suite starts.
 * No-op for the preview build.
 */
export default async function globalSetup(config: FullConfig) {
  if (process.env.QA_SERVER !== 'dev') return;
  const baseURL = config.projects[0]?.use.baseURL ?? '';
  const browser = await chromium.launch();
  const page = await browser.newPage();
  if (process.env.QA_UI !== 'v1') await seedQaLibrary(page);
  for (let pass = 0; pass < 2; pass++) {
    for (const r of process.env.QA_UI === 'v1' ? ROUTES : V2_ROUTES) {
      await page.goto(`${baseURL}${r.path}`, { waitUntil: 'networkidle' }).catch(() => undefined);
      await page.waitForTimeout(500);
    }
  }
  await browser.close();
}
