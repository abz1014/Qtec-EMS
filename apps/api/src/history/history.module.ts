import { Module } from '@nestjs/common';
import { HierarchyModule } from '../hierarchy/hierarchy.module';
import { AppConfig } from '../config';
import { APP_CONFIG, DbService } from '../db/db.service';
import { DataHealthService } from './data-health.service';
import { EnergyService } from './energy.service';
import { EventsService } from './events.service';
import { HistoryController } from './history.controller';
import { PgStatsRepository } from './pg-stats.repository';
import { StatsRepository, UnsupportedStatsRepository } from './stats.repository';
import { StatsService } from './stats.service';
import { TrendService } from './trend.service';
import { TrendsBatchService } from './trends-batch.service';

/** Selects the StatsRepository implementation for the configured DB_ENGINE (PostgreSQL only for now). */
export function createStatsRepository(config: AppConfig, db: DbService): StatsRepository {
  const engine = config.dbEngine ?? 'postgres';
  return engine === 'postgres'
    ? new PgStatsRepository(db)
    : new UnsupportedStatsRepository(String(engine));
}

@Module({
  imports: [HierarchyModule],
  controllers: [HistoryController],
  providers: [
    TrendService,
    EnergyService,
    EventsService,
    DataHealthService,
    TrendsBatchService,
    StatsService,
    {
      provide: StatsRepository,
      inject: [APP_CONFIG, DbService],
      useFactory: createStatsRepository,
    },
  ],
  exports: [StatsService, DataHealthService],
})
export class HistoryModule {}
