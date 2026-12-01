import { Controller, Get, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { DbService } from '../db/db.service';
import { version } from '../version';

@Controller('health')
export class HealthController {
  constructor(private readonly db: DbService) {}

  @Get()
  async health(@Res({ passthrough: true }) reply: FastifyReply) {
    const up = await this.db.ping();
    if (!up) reply.code(503);
    return { status: up ? 'ok' : 'degraded', db: up ? 'up' : 'down', version };
  }
}
