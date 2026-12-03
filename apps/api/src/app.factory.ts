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
      trustProxy: false,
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
  app.useGlobalFilters(new AllExceptionsFilter(spaIndex));
  app.enableShutdownHooks();
  return app;
}
