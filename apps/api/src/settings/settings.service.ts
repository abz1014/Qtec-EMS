import { BadRequestException, Injectable } from '@nestjs/common';
import {
  SETTING_CONTRACT_MDI_KW,
  SETTING_EMISSION_FACTOR,
  SETTING_ENERGY_GUARD_TOLERANCE,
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
    const [mdi, ef, tolerance, limits] = await Promise.all([
      this.repo.get(site, SETTING_CONTRACT_MDI_KW),
      this.repo.get(site, SETTING_EMISSION_FACTOR),
      this.repo.get(site, SETTING_ENERGY_GUARD_TOLERANCE),
      readSiteLimits(this.repo, site),
    ]);
    return {
      ...limits,
      siteId: site,
      contractMdiKw: settingNumber(mdi?.value),
      emissionFactorKgPerKwh: settingNumber(ef?.value),
      energyGuardTolerance: settingNumber(tolerance?.value),
      ...(this.repo.supportsEnergyGuard ? {} : { energyGuardSupported: false as const }),
    };
  }

  /** Stores the given keys as {"v": n} (null clears: stored as {"v": null}) and returns the result. */
  async updateSite(siteId: string, patch: SiteSettingsUpdate): Promise<SiteSettings> {
    const site = await this.sites.resolveSite(siteId);
    if (patch.energyGuardTolerance !== undefined && !this.repo.supportsEnergyGuard)
      throw new BadRequestException('The energy guard tolerance is not available on SQL Server');
    if (patch.contractMdiKw !== undefined)
      await this.repo.put(site, SETTING_CONTRACT_MDI_KW, { v: patch.contractMdiKw });
    if (patch.emissionFactorKgPerKwh !== undefined)
      await this.repo.put(site, SETTING_EMISSION_FACTOR, { v: patch.emissionFactorKgPerKwh });
    if (patch.energyGuardTolerance !== undefined)
      await this.repo.put(site, SETTING_ENERGY_GUARD_TOLERANCE, { v: patch.energyGuardTolerance });
    for (const n of LIMIT_NAMES) {
      const v = patch[n];
      if (v !== undefined) await this.repo.put(site, LIMIT_SETTING_KEYS[n], { v });
    }
    return this.getSite(site);
  }
}
