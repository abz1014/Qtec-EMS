import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import { AuditService } from '../auth/audit.service';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { SecuritySettingsService } from './security-settings.service';

/** Security settings (admin only, `security.manage`). One audit entry per save, in the PUT handler. */
@Controller('settings/security')
export class SecurityController {
  constructor(
    private readonly security: SecuritySettingsService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Requires('security.manage')
  get() {
    return this.security.get();
  }

  /** Any subset of the nine keys (`SecuritySettingsUpdateSchema` in the contracts); the whole save is refused when one value is out of range. */
  @Put()
  @Requires('security.manage')
  async put(@Body() body: unknown, @Req() req: AuthedRequest) {
    const { dto, changes } = await this.security.update(body ?? {}, req);
    // one entry per save with the old and new value of each changed key; a save that changes nothing writes none
    if (Object.keys(changes).length > 0) {
      await this.audit.record(req, {
        action: 'security_settings_update',
        targetType: 'system_setting',
        targetId: 'security',
        detail: { changes },
      });
    }
    return dto;
  }
}
