import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module';
import { RetentionJob } from './retention.job';
import { AlarmRetentionTarget, RETENTION_TARGETS } from './retention.targets';

/** Daily housekeeping jobs (retention purge, AD-B12). The timer starts unless RETENTION_JOB=off. */
@Module({
  imports: [SettingsModule],
  providers: [
    AlarmRetentionTarget,
    {
      provide: RETENTION_TARGETS,
      inject: [AlarmRetentionTarget],
      useFactory: (alarms: AlarmRetentionTarget) => [alarms],
    },
    RetentionJob,
  ],
  exports: [RetentionJob],
})
export class MaintenanceModule {}
