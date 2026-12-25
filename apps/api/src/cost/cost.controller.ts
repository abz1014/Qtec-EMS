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
  TariffChangePreview,
  TariffDoc,
  TariffVersion,
  TariffVersionList,
} from '@qtech-ems/contracts';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { CostService, parseCostQuery } from './cost.service';
import { TariffChangeService } from './tariff-change.service';
import { TariffVersionsService } from './tariff-versions.service';

@Controller('cost')
export class CostController {
  constructor(
    private readonly cost: CostService,
    private readonly versions: TariffVersionsService,
    private readonly changes: TariffChangeService,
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

  /** SQL Server only, audited (tariff_update) in SystemSettingsService.set. 410 on PostgreSQL, see CostService. */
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

  /** Admin. The months a change would reprice, and the token that confirms it. Writes nothing. */
  @Post('tariff/versions/preview')
  @HttpCode(200)
  @Requires('tariff.manage')
  previewVersion(@Body() body: unknown): Promise<TariffChangePreview> {
    return this.changes.preview(body);
  }

  /** Admin. Audited in TariffVersionsService.apply (tariff_version_create). 409 while unconfirmed. */
  @Post('tariff/versions')
  @Requires('tariff.manage')
  createVersion(@Body() body: unknown, @Req() req: AuthedRequest): Promise<TariffVersion> {
    return this.changes.create(body, req);
  }

  /** Admin. Audited in TariffVersionsService.apply (tariff_version_update, old and new). 409 while unconfirmed. */
  @Put('tariff/versions/:id')
  @Requires('tariff.manage')
  updateVersion(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ): Promise<TariffVersion> {
    return this.changes.update(id, body, req);
  }

  /** Admin. Audited in TariffVersionsService.apply (tariff_version_delete). `?confirm=` and `?revision=`. */
  @Delete('tariff/versions/:id')
  @HttpCode(204)
  @Requires('tariff.manage')
  async deleteVersion(
    @Param('id') id: string,
    @Query() q: { confirm?: string; revision?: string },
    @Req() req: AuthedRequest,
  ): Promise<void> {
    await this.changes.remove(id, q, req);
  }
}
