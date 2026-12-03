import { BadRequestException, Body, Controller, Get, Param, Put, Req } from '@nestjs/common';
import { SiteSettings, SiteSettingsUpdateSchema } from '@qtech-ems/contracts';
import { AuditService } from '../auth/audit.service';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { formatIssues } from '../common/zod';
import { SettingsService } from './settings.service';

@Controller('settings')
export class SettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  /** Any authenticated user (data.read): the dashboards need the contract MDI. */
  @Get('site/:id')
  site(@Param('id') id: string) {
    return this.settings.getSite(id);
  }

  /** Engineer or admin. Omitted keys stay as they are; null clears one. */
  @Put('site/:id')
  @Requires('settings.write')
  async put(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ): Promise<SiteSettings> {
    const parsed = SiteSettingsUpdateSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const res = await this.settings.updateSite(id, parsed.data);
    await this.audit.record(req, {
      action: 'settings_update',
      targetType: 'site',
      targetId: res.siteId,
      detail: { ...parsed.data },
    });
    return res;
  }
}
