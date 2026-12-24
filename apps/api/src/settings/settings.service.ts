import { Injectable } from '@nestjs/common';
import {
  SETTING_CONTRACT_MDI_KW,
  SETTING_EMISSION_FACTOR,
  LIMIT_NAMES,
  LIMIT_SETTING_KEYS,
  settingNumber,
  SiteSettings,
  SiteSettingsUpdate,
} from '@qtech-ems/contracts';
import { SettingsRepository } from '../app-db/app.repositories';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { readSiteLimits } from './site-limits';

@Injectable()
export class SettingsService {
  constructor(
    private readonly repo: SettingsRepository,
    private readonly sites: HierarchyService,
  ) {}

  /** The site's settings; a value that was never set (or is not a positive number) is null. */
  async getSite(siteId: string): Promise<SiteSettings> {
    const site = await this.sites.resolveSite(siteId);
    const [mdi, ef, limits] = await Promise.all([
      this.repo.get(site, SETTING_CONTRACT_MDI_KW),
      this.repo.get(site, SETTING_EMISSION_FACTOR),
      readSiteLimits(this.repo, site),
    ]);
    return {
      ...limits,
      siteId: site,
      contractMdiKw: settingNumber(mdi?.value),
      emissionFactorKgPerKwh: settingNumber(ef?.value),
    };
  }

  /** Stores the given keys as {"v": n} (null clears: stored as {"v": null}) and returns the result. */
  async updateSite(siteId: string, patch: SiteSettingsUpdate): Promise<SiteSettings> {
    const site = await this.sites.resolveSite(siteId);
    if (patch.contractMdiKw !== undefined)
      await this.repo.put(site, SETTING_CONTRACT_MDI_KW, { v: patch.contractMdiKw });
    if (patch.emissionFactorKgPerKwh !== undefined)
      await this.repo.put(site, SETTING_EMISSION_FACTOR, { v: patch.emissionFactorKgPerKwh });
    for (const n of LIMIT_NAMES) {
      const v = patch[n];
      if (v !== undefined) await this.repo.put(site, LIMIT_SETTING_KEYS[n], { v });
    }
    return this.getSite(site);
  }
}
