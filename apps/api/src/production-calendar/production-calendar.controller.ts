import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import type { CalendarRuleRecord, ProductionCalendarResponse } from '@qtech-ems/contracts';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { ProductionCalendarService } from './production-calendar.service';

/** The production day, shifts and week start of a site (F-1). Reads: any signed-in user. Writes: admin, audited in the service. */
@Controller('settings/site/:siteId')
export class ProductionCalendarController {
  constructor(private readonly calendar: ProductionCalendarService) {}

  @Get('production-calendar')
  get(@Param('siteId') siteId: string): Promise<ProductionCalendarResponse> {
    return this.calendar.get(siteId);
  }

  /** Audited in ProductionCalendarService.setWeekStart (settings_update, old and new day). */
  @Put('week-start')
  @Requires('calendar.manage')
  setWeekStart(
    @Param('siteId') siteId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ): Promise<{ weekStartDay: number }> {
    return this.calendar.setWeekStart(siteId, body, req);
  }

  /** Audited in ProductionCalendarService.create (production_calendar_create). */
  @Post('production-calendar')
  @Requires('calendar.manage')
  create(
    @Param('siteId') siteId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ): Promise<CalendarRuleRecord> {
    return this.calendar.create(siteId, body, req);
  }

  /** Audited in ProductionCalendarService.update (production_calendar_update, old and new values). */
  @Put('production-calendar/:id')
  @Requires('calendar.manage')
  update(
    @Param('siteId') siteId: string,
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ): Promise<CalendarRuleRecord> {
    return this.calendar.update(siteId, id, body, req);
  }

  /** Audited in ProductionCalendarService.remove (production_calendar_delete). */
  @Delete('production-calendar/:id')
  @HttpCode(204)
  @Requires('calendar.manage')
  async remove(
    @Param('siteId') siteId: string,
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ): Promise<void> {
    await this.calendar.remove(siteId, id, req, Date.now(), body);
  }
}
