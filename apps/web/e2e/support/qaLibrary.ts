import type { Page } from '@playwright/test';
import { QA_ALARM_VIEW, QA_TREND } from './routes';

/**
 * Seeds the two stored library items the v2 QA routes open (`/alarms/views/<id>`, `/trends/my/<id>`) into the mock
 * library (`qtech.mock.library`) before the app starts, and only when the key is empty (same pattern as `seedView` in
 * v2-alarm-views.spec.ts). The product mock stays free of test items. The real-API run seeds the same ids and names
 * in scripts/run-qa-live.mjs, so this is a no-op there.
 */
export async function seedQaLibrary(page: Page): Promise<void> {
  if (process.env.QA_LIVE === '1') return;
  const stamp = '2026-12-03T00:00:00.000Z';
  const base = {
    scope: 'shared',
    siteId: 'site1',
    ownerId: 'u-engineer',
    ownerName: 'Mock engineer',
    folder: '',
    schemaVersion: 1,
    revision: 1,
    createdAt: stamp,
    updatedAt: stamp,
  };
  const items = [
    {
      ...base,
      id: QA_ALARM_VIEW.id,
      kind: 'alarm_view',
      name: QA_ALARM_VIEW.name,
      doc: { schemaVersion: 1, view: 'recent' },
    },
    {
      ...base,
      id: QA_TREND.id,
      kind: 'trend',
      name: QA_TREND.name,
      doc: {
        schemaVersion: 1,
        series: [{ source: { kind: 'device', id: 'mtr-10' }, tagKey: 'p_total' }],
        period: 'last_24h',
      },
    },
  ];
  await page.addInitScript(
    ([key, list]) => {
      if (!localStorage.getItem(key as string))
        localStorage.setItem(key as string, JSON.stringify(list));
    },
    ['qtech.mock.library', items] as const,
  );
}
