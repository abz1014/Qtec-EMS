import { Controller, Get, Param } from '@nestjs/common';
import { SettingsService } from './settings.service';

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  /** Any authenticated user (data.read): the dashboards need the contract MDI. Writes arrive with A18. */
  @Get('site/:id')
  site(@Param('id') id: string) {
    return this.settings.getSite(id);
  }
}
