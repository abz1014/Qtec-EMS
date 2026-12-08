import { Controller, Get, Query, Req } from '@nestjs/common';
import type { TopologyDto } from '@qtech-ems/contracts';
import { DEV_USER, type AuthedRequest } from '../auth/auth.guard';
import { QueryReader } from '../common/query-reader';
import { TopologyService } from './topology.service';

@Controller('topology')
export class TopologyController {
  constructor(private readonly topology: TopologyService) {}

  /** data.read (see ROUTE_ACCESS). The endpoint (host, port, serial port) is only filled for engineer and above. */
  @Get()
  get(@Query() q: Record<string, unknown>, @Req() req: AuthedRequest): Promise<TopologyDto> {
    const r = new QueryReader(q);
    const siteId = r.id('siteId', false);
    r.done();
    return this.topology.get(siteId, (req.user ?? DEV_USER).role);
  }
}
