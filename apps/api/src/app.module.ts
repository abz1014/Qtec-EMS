import { DynamicModule, Module } from '@nestjs/common';
import { AppConfig } from './config';
import { DbModule } from './db/db.module';
import { APP_CONFIG } from './db/db.service';
import { DevicesModule } from './devices/devices.module';
import { HealthController } from './health/health.controller';
import { HistoryModule } from './history/history.module';
import { LiveModule } from './live/live.module';
import { OverviewModule } from './overview/overview.module';

@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [DbModule, DevicesModule, HistoryModule, OverviewModule, LiveModule],
      controllers: [HealthController],
      providers: [{ provide: APP_CONFIG, useValue: config }],
      exports: [APP_CONFIG],
      global: true,
    };
  }
}
