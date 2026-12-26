import { Global, Module } from '@nestjs/common';
import { AppConfig } from '../config';
import { APP_CONFIG } from '../db/db.service';
import {
  AlarmInstanceRepository,
  AlarmRuleRepository,
  IncidentRepository,
} from './alarm.repositories';
import { AppDbService } from './app-db.service';
import {
  AlarmRepository,
  AppRepositorySet,
  AuditRepository,
  HierarchyRepository,
  LibraryRepository,
  SessionRepository,
  SettingsRepository,
  UserRepository,
} from './app.repositories';
import { MssqlAlarmRepositories } from './mssql-alarm.repositories';
import { MssqlAppDb } from './mssql-app-db';
import { MssqlAppRepositories } from './mssql-app.repositories';
import { PgAlarmRepositories } from './pg-alarm.repositories';
import { PgAppRepositories } from './pg-app.repositories';
import { MssqlSystemSettingRepository } from './mssql-system-setting.repositories';
import { PgSystemSettingRepository } from './pg-system-setting.repositories';
import { SystemSettingRepository } from './system-setting.repositories';
import { DeviceSettingRepository } from './device-setting.repositories';
import { MssqlDeviceSettingRepository } from './mssql-device-setting.repositories';
import { PgDeviceSettingRepository } from './pg-device-setting.repositories';
import { AlarmPurgeRepository } from './alarm-purge.repositories';
import { MssqlAlarmPurgeRepository } from './mssql-alarm-purge.repositories';
import { PgAlarmPurgeRepository } from './pg-alarm-purge.repositories';
import { MssqlSecurityRepository } from './mssql-security.repositories';
import { PgSecurityRepository } from './pg-security.repositories';
import { SecurityRepository } from './security.repositories';
import { KpiRepository } from './kpi.repositories';
import { MssqlKpiRepository } from './mssql-kpi.repositories';
import { MssqlReportRunRepository } from './mssql-reports.repositories';
import { PgKpiRepository } from './pg-kpi.repositories';
import { PgReportRunRepository } from './pg-reports.repositories';
import { ReportRunRepository } from './reports.repositories';
import { PgProductionCalendarRepository } from './pg-production-calendar.repositories';
import {
  ProductionCalendarRepository,
  UnsupportedProductionCalendarRepository,
} from './production-calendar.repositories';
import { BillingRepository, UnsupportedBillingRepository } from './billing.repositories';
import { PgBillingRepository } from './pg-billing.repositories';
import {
  MeterReplacementRepository,
  UnsupportedMeterReplacementRepository,
} from './meter-replacement.repositories';
import { PgMeterReplacementRepository } from './pg-meter-replacement.repositories';
import { PgTariffVersionRepository } from './pg-tariff-version.repositories';
import {
  TariffVersionRepository,
  UnsupportedTariffVersionRepository,
} from './tariff-version.repositories';

/** The repository set of the configured engine (config.dbEngine, default postgres). */
export const APP_REPOSITORIES = Symbol('APP_REPOSITORIES');
type AppRepositories = AppRepositorySet;

/** The alarm v2 repository set (rules, instances, incidents) of the configured engine (B1.6). */
export const ALARM_REPOSITORIES = Symbol('ALARM_REPOSITORIES');
type AlarmRepositories = PgAlarmRepositories | MssqlAlarmRepositories;

/**
 * Provides the app-schema repositories. DB_ENGINE=mssql still fails config validation until F6, but
 * the MSSQL set is wired here and proven by the shared contract tests.
 *
 * SQL Server is frozen at migration 0015 (OD-09). The providers below that pick an Mssql* class stay
 * as they are. A NEW feature needs only PostgreSQL: provide its Pg* repository directly (no engine
 * switch, no Mssql* twin, no db/mssql/migrations file). That is safe because the app cannot start
 * on mssql at all today (config.ts rejects it), so no running system meets a feature without a
 * SQL Server implementation. When a client pays for SQL Server, config.ts must then make a
 * PG-only feature report "not available on SQL Server" (503) until its twin is written.
 *
 * A new METHOD on an existing repository: the Mssql* class implements the same interface, so give it a
 * stub `async newMethod(): Promise<never> { throw new Error('not available on SQL Server'); }` and make the
 * new contract cases skip the mssql engine (`describe.each(engines)(..., ({ name, setup }) => ...` then `if (name === 'mssql') return;` in the case).
 */
@Global()
@Module({
  providers: [
    AppDbService,
    {
      provide: MssqlAppDb,
      inject: [APP_CONFIG],
      useFactory: (c: AppConfig) => (c.dbEngine === 'mssql' ? new MssqlAppDb(c.databaseUrl) : null),
    },
    {
      provide: APP_REPOSITORIES,
      inject: [APP_CONFIG, AppDbService, MssqlAppDb],
      useFactory: (c: AppConfig, pg: AppDbService, ms: MssqlAppDb | null): AppRepositories =>
        c.dbEngine === 'mssql' && ms ? new MssqlAppRepositories(ms) : new PgAppRepositories(pg),
    },
    {
      provide: ALARM_REPOSITORIES,
      inject: [APP_CONFIG, AppDbService, MssqlAppDb],
      useFactory: (c: AppConfig, pg: AppDbService, ms: MssqlAppDb | null): AlarmRepositories =>
        c.dbEngine === 'mssql' && ms ? new MssqlAlarmRepositories(ms) : new PgAlarmRepositories(pg),
    },
    {
      provide: AlarmRuleRepository,
      inject: [ALARM_REPOSITORIES],
      useFactory: (r: AlarmRepositories) => r.rules,
    },
    {
      provide: AlarmInstanceRepository,
      inject: [ALARM_REPOSITORIES],
      useFactory: (r: AlarmRepositories) => r.instances,
    },
    {
      provide: IncidentRepository,
      inject: [ALARM_REPOSITORIES],
      useFactory: (r: AlarmRepositories) => r.incidents,
    },
    {
      provide: UserRepository,
      inject: [APP_REPOSITORIES],
      useFactory: (r: AppRepositories) => r.users,
    },
    {
      provide: SessionRepository,
      inject: [APP_REPOSITORIES],
      useFactory: (r: AppRepositories) => r.sessions,
    },
    {
      provide: SettingsRepository,
      inject: [APP_REPOSITORIES],
      useFactory: (r: AppRepositories) => r.settings,
    },
    {
      provide: HierarchyRepository,
      inject: [APP_REPOSITORIES],
      useFactory: (r: AppRepositories) => r.hierarchy,
    },
    {
      provide: LibraryRepository,
      inject: [APP_REPOSITORIES],
      useFactory: (r: AppRepositories) => r.library,
    },
    {
      provide: AlarmRepository,
      inject: [APP_REPOSITORIES],
      useFactory: (r: AppRepositories) => r.alarms,
    },
    {
      provide: AuditRepository,
      inject: [APP_REPOSITORIES],
      useFactory: (r: AppRepositories) => r.audit,
    },
    {
      provide: SystemSettingRepository,
      inject: [APP_CONFIG, AppDbService, MssqlAppDb],
      useFactory: (c: AppConfig, pg: AppDbService, ms: MssqlAppDb | null) =>
        c.dbEngine === 'mssql' && ms
          ? new MssqlSystemSettingRepository(ms)
          : new PgSystemSettingRepository(pg),
    },
    {
      provide: DeviceSettingRepository,
      inject: [APP_CONFIG, AppDbService, MssqlAppDb],
      useFactory: (c: AppConfig, pg: AppDbService, ms: MssqlAppDb | null) =>
        c.dbEngine === 'mssql' && ms
          ? new MssqlDeviceSettingRepository(ms)
          : new PgDeviceSettingRepository(pg),
    },
    {
      provide: AlarmPurgeRepository,
      inject: [APP_CONFIG, AppDbService, MssqlAppDb],
      useFactory: (c: AppConfig, pg: AppDbService, ms: MssqlAppDb | null) =>
        c.dbEngine === 'mssql' && ms
          ? new MssqlAlarmPurgeRepository(ms)
          : new PgAlarmPurgeRepository(pg),
    },
    {
      provide: ReportRunRepository,
      inject: [APP_CONFIG, AppDbService, MssqlAppDb],
      useFactory: (c: AppConfig, pg: AppDbService, ms: MssqlAppDb | null) =>
        c.dbEngine === 'mssql' && ms
          ? new MssqlReportRunRepository(ms)
          : new PgReportRunRepository(pg),
    },
    {
      provide: KpiRepository,
      inject: [APP_CONFIG, AppDbService, MssqlAppDb],
      useFactory: (c: AppConfig, pg: AppDbService, ms: MssqlAppDb | null) =>
        c.dbEngine === 'mssql' && ms ? new MssqlKpiRepository(ms) : new PgKpiRepository(pg),
    },
    {
      // PostgreSQL only (C-3): SQL Server is frozen, so there the version endpoints answer 501
      provide: TariffVersionRepository,
      inject: [APP_CONFIG, AppDbService],
      useFactory: (c: AppConfig, pg: AppDbService) =>
        c.dbEngine === 'mssql'
          ? new UnsupportedTariffVersionRepository()
          : new PgTariffVersionRepository(pg),
    },
    {
      // PostgreSQL only (F-1): SQL Server is frozen, so there the built-in default calendar is used
      provide: ProductionCalendarRepository,
      inject: [APP_CONFIG, AppDbService],
      useFactory: (c: AppConfig, pg: AppDbService) =>
        c.dbEngine === 'mssql'
          ? new UnsupportedProductionCalendarRepository()
          : new PgProductionCalendarRepository(pg),
    },
    {
      // PostgreSQL only (F-11): read only; nothing reads it yet
      provide: MeterReplacementRepository,
      inject: [APP_CONFIG, AppDbService],
      useFactory: (c: AppConfig, pg: AppDbService) =>
        c.dbEngine === 'mssql'
          ? new UnsupportedMeterReplacementRepository()
          : new PgMeterReplacementRepository(pg),
    },
    {
      // PostgreSQL only (F-4): SQL Server is frozen, so there every billing call answers 409
      provide: BillingRepository,
      inject: [APP_CONFIG, AppDbService],
      useFactory: (c: AppConfig, pg: AppDbService) =>
        c.dbEngine === 'mssql' ? new UnsupportedBillingRepository() : new PgBillingRepository(pg),
    },
    {
      provide: SecurityRepository,
      inject: [APP_CONFIG, AppDbService, MssqlAppDb],
      useFactory: (c: AppConfig, pg: AppDbService, ms: MssqlAppDb | null) =>
        c.dbEngine === 'mssql' && ms
          ? new MssqlSecurityRepository(ms)
          : new PgSecurityRepository(pg),
    },
  ],
  exports: [
    AppDbService,
    UserRepository,
    SessionRepository,
    SettingsRepository,
    AuditRepository,
    HierarchyRepository,
    LibraryRepository,
    AlarmRepository,
    AlarmRuleRepository,
    AlarmInstanceRepository,
    IncidentRepository,
    SystemSettingRepository,
    DeviceSettingRepository,
    AlarmPurgeRepository,
    SecurityRepository,
    TariffVersionRepository,
    ProductionCalendarRepository,
    ReportRunRepository,
    KpiRepository,
    BillingRepository,
    MeterReplacementRepository,
  ],
})
export class AppDbModule {}
