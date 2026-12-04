import { Body, Controller, Get, Put, Query, Req } from '@nestjs/common';
import type { CostResponse, TariffDoc } from '@qtech-ems/contracts';
import { Requires } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { CostService, parseCostQuery } from './cost.service';

@Controller('cost')
export class CostController {
  constructor(private readonly cost: CostService) {}

  /** `configured: false` (no amounts) until the tariff rates are set in Setup. */
  @Get()
  get(@Query() q: Record<string, unknown>): Promise<CostResponse> {
    return this.cost.cost(parseCostQuery(q));
  }

  @Get('tariff')
  tariff(): Promise<TariffDoc> {
    return this.cost.getTariff();
  }

  /** Audited (tariff_update) in SystemSettingsService.set. */
  @Put('tariff')
  @Requires('settings.write')
  setTariff(@Body() body: unknown, @Req() req: AuthedRequest): Promise<TariffDoc> {
    return this.cost.setTariff(body, req);
  }
}
