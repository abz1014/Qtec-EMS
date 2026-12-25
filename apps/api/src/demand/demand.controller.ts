import { Controller, Get, Query } from '@nestjs/common';
import { DemandService, parseDemandQuery } from './demand.service';

@Controller()
export class DemandController {
  constructor(private readonly demand: DemandService) {}

  /** The one demand figure of a range (any authenticated user, data.read). */
  @Get('demand')
  get(@Query() query: Record<string, unknown>) {
    return this.demand.demand(parseDemandQuery(query));
  }
}
