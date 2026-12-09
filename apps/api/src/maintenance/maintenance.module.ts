import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module';
import { RetentionJob } from './retention.job';
import { AlarmRetentionTarget, AuditRetentionTarget, RETENTION_TARGETS } from './retention.targets';

/** Daily housekeeping jobs (retention purge, AD-B12). The timer starts unless RETENTION_JOB=off. */
@Module({
  imports: [SettingsModule],
  providers: [
    AlarmRetentionTarget,
    AuditRetentionTarget,
    {
      provide: RETENTION_TARGETS,
      inject: [AlarmRetentionTarget, AuditRetentionTarget],
      useFactory: (alarms: AlarmRetentionTarget, audit: AuditRetentionTarget) => [alarms, audit],
    },
    RetentionJob,
  ],
  exports: [RetentionJob],
})
export class MaintenanceModule {}
