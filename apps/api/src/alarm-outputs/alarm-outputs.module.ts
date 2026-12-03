import { Module } from '@nestjs/common';
import { AlarmsModule } from '../alarms/alarms.module';
import { HierarchyModule } from '../hierarchy/hierarchy.module';
import { AlarmOutputsController } from './alarm-outputs.controller';
import { AlarmOutputService } from './alarm-outputs.service';

@Module({
  imports: [AlarmsModule, HierarchyModule],
  controllers: [AlarmOutputsController],
  providers: [AlarmOutputService],
})
export class AlarmOutputsModule {}
