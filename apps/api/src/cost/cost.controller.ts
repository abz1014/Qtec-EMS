import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import type {
  CostResponse,
  TariffDoc,
  TariffVersion,
  TariffVersionList,
} from '@qtech-ems/contracts';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { CostService, parseCostQuery } from './cost.service';
import { TariffVersionsService } from './tariff-versions.service';

@Controller('cost')
export class CostController {
  constructor(
    private readonly cost: CostService,
    private readonly versions: TariffVersionsService,
  ) {}

  /** `configured: false` (no amounts) until the tariff rates are set in Setup. */
  @Get()
  get(@Query() q: Record<string, unknown>): Promise<CostResponse> {
    return this.cost.cost(parseCostQuery(q));
  }

  @Get('tariff')
  tariff(): Promise<TariffDoc> {
    return this.cost.getTariff();
  }

  /** SQL Server: audited (tariff_update) in SystemSettingsService.set. PostgreSQL: first save only, see CostService. */
  @Put('tariff')
  @Requires('settings.write')
  setTariff(@Body() body: unknown, @Req() req: AuthedRequest): Promise<TariffDoc> {
    return this.cost.setTariff(body, req);
  }

  /** Versions, version 1 first; `inForce` marks the one in force now. 501 on SQL Server. */
  @Get('tariff/versions')
  listVersions(): Promise<TariffVersionList> {
    return this.versions.list();
  }

  /** Admin. Audited in TariffVersionsService (tariff_version_create). */
  @Post('tariff/versions')
  @Requires('tariff.manage')
  createVersion(@Body() body: unknown, @Req() req: AuthedRequest): Promise<TariffVersion> {
    return this.versions.create(body, req);
  }

  /** Admin. Audited in TariffVersionsService (tariff_version_update, old and new values). */
  @Put('tariff/versions/:id')
  @Requires('tariff.manage')
  updateVersion(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ): Promise<TariffVersion> {
    return this.versions.update(id, body, req);
  }

  /** Admin. Audited in TariffVersionsService (tariff_version_delete). */
  @Delete('tariff/versions/:id')
  @HttpCode(204)
  @Requires('tariff.manage')
  async deleteVersion(@Param('id') id: string, @Req() req: AuthedRequest): Promise<void> {
    await this.versions.remove(id, req);
  }
}
