import { DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AlarmsModule } from './alarms/alarms.module';
import { AppDbModule } from './app-db/app-db.module';
import { AuthModule } from './auth/auth.module';
import { AuthGuard } from './auth/auth.guard';
import { AppConfig } from './config';
import { UsersModule } from './users/users.module';
import { DbModule } from './db/db.module';
import { APP_CONFIG } from './db/db.service';
import { BillingModule } from './billing/billing.module';
import { CostModule } from './cost/cost.module';
import { DemandModule } from './demand/demand.module';
import { DevicesModule } from './devices/devices.module';
import { EnergyGuardModule } from './energy-guard/energy-guard.module';
import { HealthController } from './health/health.controller';
import { HierarchyModule } from './hierarchy/hierarchy.module';
import { HistoryModule } from './history/history.module';
import { LibraryModule } from './library/library.module';
import { LiveModule } from './live/live.module';
import { MaintenanceModule } from './maintenance/maintenance.module';
import { OverviewModule } from './overview/overview.module';
import { ProductionCalendarModule } from './production-calendar/production-calendar.module';
import { ReportsModule } from './reports/reports.module';
import { SettingsModule } from './settings/settings.module';
import { TopologyModule } from './topology/topology.module';
import { WeatherModule } from './weather/weather.module';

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
        EnergyGuardModule,
        HistoryModule,
        HierarchyModule,
        SettingsModule,
        OverviewModule,
        ProductionCalendarModule,
        BillingModule,
        LibraryModule,
        LiveModule,
        AlarmsModule,
        CostModule,
        DemandModule,
        WeatherModule,
        TopologyModule,
        MaintenanceModule,
        ReportsModule,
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
