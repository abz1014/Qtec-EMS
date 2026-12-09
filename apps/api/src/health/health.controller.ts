import { Controller, Get, Optional, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AlarmEngineService } from '../alarms/alarm-engine.service';
import { Public } from '../auth/auth.decorators';
import { AuthService } from '../auth/auth.service';
import { DbService } from '../db/db.service';
import { LiveRelayService } from '../live/live-relay.service';
import { version } from '../version';

@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly db: DbService,
    private readonly live: LiveRelayService,
    @Optional() private readonly alarms?: AlarmEngineService,
    @Optional() private readonly auth?: AuthService,
  ) {}

  @Get()
  async health(@Res({ passthrough: true }) reply: FastifyReply) {
    const up = await this.db.ping();
    if (!up) reply.code(503);
    return {
      status: up ? 'ok' : 'degraded',
      db: up ? 'up' : 'down',
      live: this.live.status(),
      version,
      // 'memory' while the login_attempt table is unusable: lockouts still hold, but counts do not survive a restart
      ...(this.auth ? { loginLimiter: await this.auth.limiter.status() } : {}),
      ...(this.alarms ? { alarmWrites: this.alarms.writeStats() } : {}),
    };
  }
}
