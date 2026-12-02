import { Global, Module } from '@nestjs/common';
import { AppDbService } from './app-db.service';
import {
  AuditRepository,
  SessionRepository,
  SettingsRepository,
  UserRepository,
} from './app.repositories';
import { PgAppRepositories } from './pg-app.repositories';

/** Provides the app-schema repositories (PostgreSQL; the MSSQL set arrives with A15). */
@Global()
@Module({
  providers: [
    AppDbService,
    PgAppRepositories,
    {
      provide: UserRepository,
      inject: [PgAppRepositories],
      useFactory: (r: PgAppRepositories) => r.users,
    },
    {
      provide: SessionRepository,
      inject: [PgAppRepositories],
      useFactory: (r: PgAppRepositories) => r.sessions,
    },
    {
      provide: SettingsRepository,
      inject: [PgAppRepositories],
      useFactory: (r: PgAppRepositories) => r.settings,
    },
    {
      provide: AuditRepository,
      inject: [PgAppRepositories],
      useFactory: (r: PgAppRepositories) => r.audit,
    },
  ],
  exports: [AppDbService, UserRepository, SessionRepository, SettingsRepository, AuditRepository],
})
export class AppDbModule {}
