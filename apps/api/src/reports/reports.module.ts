import { Module } from '@nestjs/common';
import { CostModule } from '../cost/cost.module';
import { EnergyGuardModule } from '../energy-guard/energy-guard.module';
import { HierarchyModule } from '../hierarchy/hierarchy.module';
import { NodeEnergyService } from '../hierarchy/node-energy.service';
import { HistoryModule } from '../history/history.module';
import { ProductionCalendarModule } from '../production-calendar/production-calendar.module';
import { SettingsModule } from '../settings/settings.module';
import { TopologyModule } from '../topology/topology.module';
import { ReportPortsService } from './report-ports.service';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

/** Report templates, previews and runs (B5.4e). Reads existing services through `ReportPortsService`, never edits them. */
@Module({
  imports: [
    HierarchyModule,
    HistoryModule,
    CostModule,
    SettingsModule,
    TopologyModule,
    ProductionCalendarModule,
    EnergyGuardModule,
  ],
  controllers: [ReportsController],
  providers: [NodeEnergyService, ReportPortsService, ReportsService],
  exports: [ReportsService],
})
export class ReportsModule {}
