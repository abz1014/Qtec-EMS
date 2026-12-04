import { Global, Module } from '@nestjs/common';
import { AppConfig } from '../config';
import { APP_CONFIG } from '../db/db.service';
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
import { MssqlAppDb } from './mssql-app-db';
import { MssqlAppRepositories } from './mssql-app.repositories';
import { PgAppRepositories } from './pg-app.repositories';
import { MssqlSystemSettingRepository } from './mssql-system-setting.repositories';
import { PgSystemSettingRepository } from './pg-system-setting.repositories';
import { SystemSettingRepository } from './system-setting.repositories';

/** The repository set of the configured engine (config.dbEngine, default postgres). */
export const APP_REPOSITORIES = Symbol('APP_REPOSITORIES');
type AppRepositories = AppRepositorySet;

/**
 * Provides the app-schema repositories. DB_ENGINE=mssql still fails config validation until F6, but
 * the MSSQL set is wired here and proven by the shared contract tests.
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
    SystemSettingRepository,
  ],
})
export class AppDbModule {}
