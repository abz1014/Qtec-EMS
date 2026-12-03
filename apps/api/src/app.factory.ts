import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { ConsoleLogger, LoggerService } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { CORS_ORIGINS } from './common/cors';
import { AppConfig } from './config';

export const GLOBAL_PREFIX = 'api/v1';

/** Structured JSON logs (one object per line). */
export function createLogger(): LoggerService {
  return new ConsoleLogger({ json: true, colors: false });
}

export async function createApp(
  config: AppConfig,
  logger: LoggerService | false = createLogger(),
): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register(config),
    new FastifyAdapter({
      // X-Forwarded-For is ignored unless the operator names the proxy addresses to believe.
      trustProxy: config.trustProxy?.length ? config.trustProxy : false,
      ...(config.tlsCertFile && config.tlsKeyFile
        ? {
            https: {
              cert: readFileSync(config.tlsCertFile),
              key: readFileSync(config.tlsKeyFile),
              minVersion: 'TLSv1.2' as const,
            },
          }
        : {}),
    }),
    { logger },
  );
  app.setGlobalPrefix(GLOBAL_PREFIX);
  // Dev only: the Vite dev server. Same-origin production needs no CORS.
  app.enableCors({ origin: [...CORS_ORIGINS], methods: ['GET', 'HEAD', 'OPTIONS'] });
  let spaIndex: string | undefined;
  if (config.webDist) {
    spaIndex = readFileSync(join(config.webDist, 'index.html'), 'utf8');
    await app.register(fastifyStatic, { root: config.webDist, wildcard: true });
  }
  await app.register(fastifyCookie);
  addSecurityHeaders(app, config, spaIndex);
  app.useGlobalFilters(new AllExceptionsFilter(spaIndex));
  app.enableShutdownHooks();
  return app;
}

/** Content-Security-Policy for the web app; inline scripts (the theme bootstrap) are allowed by hash only. */
export function buildCsp(spaIndex: string | undefined): string {
  const hashes = [
    ...(spaIndex ?? '').matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi),
  ].map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`);
  return [
    "default-src 'self'",
    `script-src 'self' ${hashes.join(' ')}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Browser hardening headers on every response; API responses are never cached. */
function addSecurityHeaders(
  app: NestFastifyApplication,
  config: AppConfig,
  spaIndex: string | undefined,
): void {
  const csp = buildCsp(spaIndex);
  const https = Boolean(config.tlsCertFile || config.tlsOffload);
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onSend', async (req, reply, payload) => {
      void reply.header('x-content-type-options', 'nosniff');
      void reply.header('x-frame-options', 'DENY');
      void reply.header('referrer-policy', 'no-referrer');
      void reply.header('content-security-policy', csp);
      if (https) void reply.header('strict-transport-security', 'max-age=15552000');
      if (req.url.startsWith(`/${GLOBAL_PREFIX}/`) && !reply.hasHeader('cache-control')) {
        void reply.header('cache-control', 'no-store');
      }
      return payload;
    });
}
