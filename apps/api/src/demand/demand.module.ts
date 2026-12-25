import { Module } from '@nestjs/common';
import { HierarchyModule } from '../hierarchy/hierarchy.module';
import { SettingsModule } from '../settings/settings.module';
import { DemandController } from './demand.controller';
import { DemandService } from './demand.service';

/** Demand calculated from the kWh counters (F-2). */
@Module({
  imports: [HierarchyModule, SettingsModule],
  controllers: [DemandController],
  providers: [DemandService],
  exports: [DemandService],
})
export class DemandModule {}
