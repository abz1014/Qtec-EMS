import { Injectable } from '@nestjs/common';
import type { SiteSettings, SiteSettingsUpdate } from '@qtech-ems/contracts';
import { SettingsRepository, type SettingRecord } from '../app-db/app.repositories';

/** Reads a number out of a stored {"v": n} object; anything else reads as not set. */
function num(rec: SettingRecord | undefined): number | null {
  const v = (rec?.value as { v?: unknown } | null | undefined)?.v;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

@Injectable()
export class SettingsService {
  constructor(private readonly repo: SettingsRepository) {}

  async get(siteId: string): Promise<SiteSettings> {
    const byKey = new Map((await this.repo.list(siteId)).map((r) => [r.key, r]));
    const mdi = byKey.get('contract_mdi_kw');
    const ef = byKey.get('emission_factor_kg_per_kwh');
    const times = [mdi, ef]
      .filter((r): r is SettingRecord => r !== undefined)
      .map((r) => r.updatedAt);
    return {
      siteId,
      contractMdiKw: num(mdi),
      emissionFactorKgPerKwh: num(ef),
      updatedAt: times.length
        ? new Date(Math.max(...times.map((t) => t.getTime()))).toISOString()
        : null,
    };
  }

  async update(siteId: string, patch: SiteSettingsUpdate): Promise<SiteSettings> {
    if (patch.contractMdiKw !== undefined)
      await this.repo.put(siteId, 'contract_mdi_kw', { v: patch.contractMdiKw });
    if (patch.emissionFactorKgPerKwh !== undefined)
      await this.repo.put(siteId, 'emission_factor_kg_per_kwh', {
        v: patch.emissionFactorKgPerKwh,
      });
    return this.get(siteId);
  }
}
