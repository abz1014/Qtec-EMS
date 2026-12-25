import { Controller, Get, Req, Res, ServiceUnavailableException } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { BackgroundRoute } from '../auth/auth.decorators';
import type { AuthedRequest } from '../auth/auth.guard';
import { CORS_ORIGINS } from '../common/cors';
import { LiveClient, LiveRelayService } from './live-relay.service';

/** A client whose socket buffer grows beyond this is dropped. */
const MAX_BUFFERED_BYTES = 1024 * 1024;

@Controller('live')
export class LiveController {
  constructor(private readonly relay: LiveRelayService) {}

  @Get()
  @BackgroundRoute()
  stream(@Req() req: AuthedRequest, @Res() reply: FastifyReply): void {
    if (this.relay.closing()) {
      throw new ServiceUnavailableException('shutting down');
    }
    if (this.relay.clientCount() >= this.relay.maxClients) {
      throw new ServiceUnavailableException('too many live clients');
    }
    const raw = reply.raw;
    const headers: Record<string, string> = {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
      connection: 'keep-alive',
    };
    const origin = req.headers.origin;
    if (origin && CORS_ORIGINS.includes(origin)) {
      headers['access-control-allow-origin'] = origin;
      headers['vary'] = 'Origin';
    }
    reply.hijack(); // the response stays open; Fastify must not send or end it
    raw.writeHead(200, headers);
    raw.write('retry: 3000\n\n');

    const client: LiveClient = {
      sessionHash: req.session?.tokenHash,
      close: () => raw.end(),
      send: (chunk) => {
        if (raw.destroyed || raw.writableEnded) return false;
        if (raw.writableLength > MAX_BUFFERED_BYTES) {
          raw.destroy();
          return false;
        }
        raw.write(chunk);
        return true;
      },
    };
    raw.on('close', () => this.relay.unsubscribe(client));
    if (!this.relay.subscribe(client)) {
      raw.end();
    }
  }
}
