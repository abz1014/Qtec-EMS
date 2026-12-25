import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Put,
  Req,
} from '@nestjs/common';
import {
  SiteLimits,
  SiteSettings,
  SiteSettingsUpdateSchema,
  hasPermission,
  limitPairErrors,
} from '@qtech-ems/contracts';
import type { AppConfig } from '../config';
import { APP_CONFIG } from '../db/db.service';
import { AuditService } from '../auth/audit.service';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { formatIssues } from '../common/zod';
import { SettingsService } from './settings.service';

const DEMAND_KEYS: ReadonlySet<string> = new Set(['demandIntervalMin', 'demandMethod']);

@Controller('settings')
export class SettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Any authenticated user (data.read): the dashboards need the contract MDI. */
  @Get('site/:id')
  site(@Param('id') id: string) {
    return this.settings.getSite(id);
  }

  /**
   * The limits are admin only (`limits.write`); the demand interval and method alone stay open to engineers
   * (`settings.write`), as before. Omitted keys stay as they are; null clears one.
   */
  @Put('site/:id')
  @Requires('settings.write')
  async put(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ): Promise<SiteSettings> {
    const parsed = SiteSettingsUpdateSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    // the value a change was made from is not a setting of its own
    const { energyGuardToleranceWas, ...patch } = parsed.data;
    const limits = Object.keys(patch).filter((k) => !DEMAND_KEYS.has(k));
    // AUTH=off checks no role anywhere (loopback dev and demo)
    const checked = (this.config.auth ?? 'on') !== 'off';
    if (checked && limits.length > 0 && !hasPermission(req.user!.role, 'limits.write'))
      throw new ForbiddenException('Only administrators can change limits and targets');
    const before = await this.settings.getSite(id);
    const bad = limitPairErrors(before, parsed.data as Partial<SiteLimits>);
    if (bad.length > 0) throw new BadRequestException(bad.map((e) => e.text).join(' '));
    const res = await this.settings.updateSite(id, parsed.data, req.user?.username ?? null);
    const was = Object.fromEntries(
      Object.keys(patch).map((k) => [k, before[k as keyof SiteSettings] ?? null]),
    );
    // the save only happens if this is what it replaced
    if (patch.energyGuardTolerance !== undefined)
      was.energyGuardTolerance = energyGuardToleranceWas ?? null;
    await this.audit.record(req, {
      action: 'settings_update',
      targetType: 'site',
      targetId: res.siteId,
      // the new values under their own names, what they replaced under `previous`
      detail: { ...patch, previous: was },
    });
    return res;
  }
}
