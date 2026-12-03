import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { createApp, createLogger } from './app.factory';
import { loadConfig, redactDsn } from './config';

async function bootstrap(): Promise<void> {
  const logger = createLogger();
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    logger.error((err as Error).message, 'Bootstrap');
    process.exit(1);
  }

  const log = new Logger('Bootstrap');
  if (config.auth === 'off') {
    log.warn(
      'AUTH=off: every request acts as "dev (engineer)"; loopback only, never for production',
    );
  }
  const app = await createApp(config, logger);
  await app.listen(config.port, config.host);
  log.log(
    `listening on ${config.tlsCertFile ? 'https' : 'http'}://${config.host}:${config.port}/api/v1 (db ${redactDsn(config.databaseUrl)})`,
  );
}

void bootstrap();
