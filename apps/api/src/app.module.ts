import { DynamicModule, Module } from '@nestjs/common';
import { AppConfig } from './config';
import { DbModule } from './db/db.module';
import { APP_CONFIG } from './db/db.service';
import { DevicesModule } from './devices/devices.module';
import { HealthController } from './health/health.controller';

@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [DbModule, DevicesModule],
      controllers: [HealthController],
      providers: [{ provide: APP_CONFIG, useValue: config }],
      exports: [APP_CONFIG],
      global: true,
    };
  }
}
