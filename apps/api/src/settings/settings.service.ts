import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import {
  DEFAULT_DEMAND_SETUP,
  DEMAND_INTERVALS,
  DEMAND_METHODS,
  DemandSetup,
  SETTING_CONTRACT_MDI_KW,
  SETTING_DEMAND_INTERVAL_MIN,
  SETTING_DEMAND_METHOD,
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
    const [mdi, ef, tolerance, dInt, dMeth, limits] = await Promise.all([
      this.repo.get(site, SETTING_CONTRACT_MDI_KW),
      this.repo.get(site, SETTING_EMISSION_FACTOR),
      this.repo.get(site, SETTING_ENERGY_GUARD_TOLERANCE),
      this.repo.get(site, SETTING_DEMAND_INTERVAL_MIN),
      this.repo.get(site, SETTING_DEMAND_METHOD),
      readSiteLimits(this.repo, site),
    ]);
    const interval = settingNumber(dInt?.value);
    const method = (dMeth?.value as { v?: unknown } | undefined)?.v;
    return {
      ...limits,
      siteId: site,
      contractMdiKw: settingNumber(mdi?.value),
      emissionFactorKgPerKwh: settingNumber(ef?.value),
      energyGuardTolerance: settingNumber(tolerance?.value),
      ...(this.repo.supportsEnergyGuard ? {} : { energyGuardSupported: false as const }),
      demandIntervalMin: (DEMAND_INTERVALS as readonly number[]).includes(interval ?? 0)
        ? (interval as DemandSetup['intervalMin'])
        : DEFAULT_DEMAND_SETUP.intervalMin,
      demandMethod: (DEMAND_METHODS as readonly unknown[]).includes(method)
        ? (method as DemandSetup['method'])
        : DEFAULT_DEMAND_SETUP.method,
    };
  }

  /** The demand interval and method of the site (A1), defaults when never set. */
  async demandSetup(siteId: string): Promise<DemandSetup> {
    const s = await this.getSite(siteId);
    return { intervalMin: s.demandIntervalMin, method: s.demandMethod };
  }

  /** Stores the given keys as {"v": n} (null clears: stored as {"v": null}) and returns the result. */
  async updateSite(
    siteId: string,
    patch: SiteSettingsUpdate,
    by: string | null = null,
  ): Promise<SiteSettings> {
    const site = await this.sites.resolveSite(siteId);
    if (patch.energyGuardTolerance !== undefined && !this.repo.supportsEnergyGuard)
      throw new BadRequestException('The energy guard tolerance is not available on SQL Server');
    const values: { key: string; value: { v: unknown } }[] = [];
    const add = (key: string, v: unknown) => {
      if (v !== undefined) values.push({ key, value: { v } });
    };
    add(SETTING_CONTRACT_MDI_KW, patch.contractMdiKw);
    add(SETTING_EMISSION_FACTOR, patch.emissionFactorKgPerKwh);
    add(SETTING_ENERGY_GUARD_TOLERANCE, patch.energyGuardTolerance);
    add(SETTING_DEMAND_INTERVAL_MIN, patch.demandIntervalMin);
    add(SETTING_DEMAND_METHOD, patch.demandMethod);
    for (const n of LIMIT_NAMES) add(LIMIT_SETTING_KEYS[n], patch[n]);
    const stored = await this.repo.save(
      site,
      values,
      by,
      patch.energyGuardTolerance === undefined
        ? undefined
        : { key: SETTING_ENERGY_GUARD_TOLERANCE, value: patch.energyGuardToleranceWas ?? null },
    );
    if (!stored)
      throw new ConflictException(
        'The tolerance was changed after you opened this page, perhaps by your own earlier save. This save was not stored. Reload the page and check before you try again.',
      );
    return this.getSite(site);
  }
}
