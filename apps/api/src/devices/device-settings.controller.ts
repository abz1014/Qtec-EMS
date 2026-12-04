import { BadRequestException, Body, Controller, Get, Param, Put, Req } from '@nestjs/common';
import { DeviceSettings, DeviceSettingsUpdateSchema } from '@qtech-ems/contracts';
import { AuditService } from '../auth/audit.service';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { formatIssues } from '../common/zod';
import { DeviceSettingsService, toChanges } from './device-settings.service';
import { DeviceIdPipe } from './id.pipe';

/** Nameplate settings for the % load figures (plan rev 3 M4). Read: data.read; write: devices.settings.write. */
@Controller('devices')
export class DeviceSettingsController {
  constructor(
    private readonly settings: DeviceSettingsService,
    private readonly audit: AuditService,
  ) {}

  @Get(':id/settings')
  get(@Param('id', DeviceIdPipe) id: string): Promise<DeviceSettings> {
    return this.settings.get(id);
  }

  /** Omitted keys stay as they are; null clears one. */
  @Put(':id/settings')
  @Requires('devices.settings.write')
  async put(
    @Param('id', DeviceIdPipe) id: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ): Promise<DeviceSettings> {
    const parsed = DeviceSettingsUpdateSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const res = await this.settings.update(id, parsed.data, req.user?.id ?? null);
    await this.audit.record(req, {
      action: 'device_settings_update',
      targetType: 'device',
      targetId: id,
      detail: { ...toChanges(parsed.data) },
    });
    return res;
  }
}
