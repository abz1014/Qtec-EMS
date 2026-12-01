import { ConsoleLogger, LoggerService } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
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
    new FastifyAdapter({ trustProxy: false }),
    { logger },
  );
  app.setGlobalPrefix(GLOBAL_PREFIX);
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableShutdownHooks();
  return app;
}
