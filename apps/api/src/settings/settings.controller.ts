import { BadRequestException, Body, Controller, Get, Param, Put, Req } from '@nestjs/common';
import { SiteSettings, SiteSettingsUpdateSchema } from '@qtech-ems/contracts';
import { AuditService } from '../auth/audit.service';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { formatIssues } from '../common/zod';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { SettingsService } from './settings.service';

@Controller('settings/site')
export class SettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly hierarchy: HierarchyService,
    private readonly audit: AuditService,
  ) {}

  /** Any signed-in user can read (gauges use the values). 404 for an unknown site. */
  @Get(':id')
  async get(@Param('id') id: string): Promise<SiteSettings> {
    return this.settings.get(await this.hierarchy.resolveSite(id));
  }

  /** Engineer or admin. Omitted keys stay as they are; null clears one. */
  @Put(':id')
  @Requires('settings.write')
  async put(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ): Promise<SiteSettings> {
    const siteId = await this.hierarchy.resolveSite(id);
    const parsed = SiteSettingsUpdateSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const res = await this.settings.update(siteId, parsed.data);
    await this.audit.record(req, {
      action: 'settings_update',
      targetType: 'site',
      targetId: siteId,
      detail: { ...parsed.data },
    });
    return res;
  }
}
