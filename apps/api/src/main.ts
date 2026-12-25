import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { createApp, createLogger } from './app.factory';
import { assertRemoteReady } from './auth/startup';
import { guardStop, installStops } from './common/stop-guard';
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
  for (const f of [config.tlsCertFile, config.tlsKeyFile]) {
    if (f && !existsSync(f)) {
      logger.error(`TLS file not found: ${f}`, 'Bootstrap');
      process.exit(1);
    }
  }
  const app = await createApp(config, logger);
  try {
    await app.init();
    await assertRemoteReady(app, config);
  } catch (err) {
    logger.error((err as Error).message, 'Bootstrap');
    await app.close();
    process.exit(1);
  }
  await app.listen(config.port, config.host);
  // Windows service host (D-1): closing our standard input means "stop"; same graceful path as SIGTERM.
  installStops({
    signals: process,
    env: process.env,
    stdin: process.stdin,
    // a stop while the database does not answer ends after a few seconds
    guard: () => void guardStop(config.databaseUrl, () => process.exit(0)),
    close: () => {
      log.log('standard input closed: shutting down');
      app
        .close()
        .then(() => process.exit(0))
        .catch((err: Error) => {
          logger.error(err.message, 'Shutdown');
          process.exit(1);
        });
    },
  });
  log.log(
    `listening on ${config.tlsCertFile ? 'https' : 'http'}://${config.host}:${config.port}/api/v1 (db ${redactDsn(config.databaseUrl)})`,
  );
}

void bootstrap();
