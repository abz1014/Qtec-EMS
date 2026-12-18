import { Module } from '@nestjs/common';
import { CatchUpHistory, PgCatchUpHistory } from './catchup-history';
import { PreviewDb } from '../db/preview-db';
import { SettingsModule } from '../settings/settings.module';
import { HierarchyModule } from '../hierarchy/hierarchy.module';
import { LiveModule } from '../live/live.module';
import { AlarmEngineService } from './alarm-engine.service';
import { AlarmNotifier, NoopAlarmNotifier } from './alarm-notifier';
import { AlarmRulePreviewService } from './alarm-rules.preview';
import { AlarmRulesController } from './alarm-rules.controller';
import { AlarmRulesService } from './alarm-rules.service';
import { AlarmsController } from './alarms.controller';
import { AlarmsService } from './alarms.service';
import { IncidentsController } from './incidents.controller';
import { ScopeResolver } from './scope-resolver';
import { SystemHealthChecks } from './system-health.checks';

@Module({
  imports: [HierarchyModule, LiveModule, SettingsModule],
  controllers: [AlarmsController, AlarmRulesController, IncidentsController],
  providers: [
    AlarmEngineService,
    AlarmsService,
    AlarmRulesService,
    AlarmRulePreviewService,
    PreviewDb,
    ScopeResolver,
    SystemHealthChecks,
    { provide: AlarmNotifier, useClass: NoopAlarmNotifier },
    { provide: CatchUpHistory, useClass: PgCatchUpHistory },
  ],
  exports: [AlarmsService, AlarmEngineService],
})
export class AlarmsModule {}
