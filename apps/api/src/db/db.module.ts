import { Global, Module } from '@nestjs/common';
import { AppConfig } from '../config';
import { HistoryRepository } from '../history/history.repository';
import { PgHistoryRepository } from '../history/pg-history.repository';
import { APP_CONFIG, DbService } from './db.service';

/** Selects the HistoryRepository implementation for the configured DB_ENGINE. */
export function createHistoryRepository(config: AppConfig, db: DbService): HistoryRepository {
  const engine = config.dbEngine ?? 'postgres';
  switch (engine) {
    case 'postgres':
      return new PgHistoryRepository(db);
    default:
      throw new Error(`DB_ENGINE "${String(engine)}" is not supported yet`);
  }
}

@Global()
@Module({
  providers: [
    DbService,
    {
      provide: HistoryRepository,
      inject: [APP_CONFIG, DbService],
      useFactory: createHistoryRepository,
    },
  ],
  exports: [DbService, HistoryRepository],
})
export class DbModule {}
