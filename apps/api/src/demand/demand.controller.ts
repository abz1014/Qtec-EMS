import { Controller, Get, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { DemandService, parseDemandQuery } from './demand.service';

@Controller()
export class DemandController {
  constructor(private readonly demand: DemandService) {}

  /** The one demand figure of a range (any authenticated user, data.read). */
  @Get('demand')
  get(@Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: FastifyReply) {
    const q = parseDemandQuery(query);
    const gone = new AbortController();
    // closed before the answer was sent: nobody is waiting for it any more
    reply.raw.on('close', () => {
      if (!reply.raw.writableFinished) gone.abort();
    });
    return this.demand.demand(q, new Date(), gone.signal);
  }
}
