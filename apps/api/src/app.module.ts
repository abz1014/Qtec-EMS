import { DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AlarmOutputsModule } from './alarm-outputs/alarm-outputs.module';
import { AlarmsModule } from './alarms/alarms.module';
import { AppDbModule } from './app-db/app-db.module';
import { AuthModule } from './auth/auth.module';
import { AuthGuard } from './auth/auth.guard';
import { AppConfig } from './config';
import { UsersModule } from './users/users.module';
import { DbModule } from './db/db.module';
import { APP_CONFIG } from './db/db.service';
import { DevicesModule } from './devices/devices.module';
import { HealthController } from './health/health.controller';
import { HierarchyModule } from './hierarchy/hierarchy.module';
import { HistoryModule } from './history/history.module';
import { LibraryModule } from './library/library.module';
import { LiveModule } from './live/live.module';
import { OverviewModule } from './overview/overview.module';
import { SettingsModule } from './settings/settings.module';

@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        DbModule,
        AppDbModule,
        AuthModule,
        UsersModule,
        DevicesModule,
        HistoryModule,
        HierarchyModule,
        SettingsModule,
        OverviewModule,
        LibraryModule,
        LiveModule,
        AlarmsModule,
        AlarmOutputsModule,
      ],
      controllers: [HealthController],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: APP_GUARD, useClass: AuthGuard },
      ],
      exports: [APP_CONFIG],
      global: true,
    };
  }
}
