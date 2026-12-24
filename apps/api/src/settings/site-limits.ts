import {
  LIMIT_NAMES,
  LIMIT_SETTING_KEYS,
  settingNumber,
  type SiteLimits,
} from '@qtech-ems/contracts';
import type { SettingsRepository } from '../app-db/app.repositories';

/** The limits the site entered on "Limits and targets" (null = not entered). */
export async function readSiteLimits(
  repo: SettingsRepository,
  siteId: string,
): Promise<SiteLimits> {
  const rows = await Promise.all(
    LIMIT_NAMES.map(
      async (n) =>
        [n, settingNumber((await repo.get(siteId, LIMIT_SETTING_KEYS[n]))?.value)] as const,
    ),
  );
  return Object.fromEntries(rows) as SiteLimits;
}
