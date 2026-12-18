import { Module } from '@nestjs/common';
import { BalanceController } from './balance.controller';
import { BalanceService } from './balance.service';
import { ProductionCalendarModule } from '../production-calendar/production-calendar.module';
import { EnergyAverageService } from './energy-average.service';
import { NodeEnergyController } from './node-energy.controller';
import { NodeEnergyService } from './node-energy.service';
import { HierarchyController, SitesController } from './hierarchy.controller';
import { HierarchyService } from './hierarchy.service';

@Module({
  imports: [ProductionCalendarModule],
  controllers: [HierarchyController, SitesController, BalanceController, NodeEnergyController],
  providers: [HierarchyService, BalanceService, NodeEnergyService, EnergyAverageService],
  exports: [HierarchyService, BalanceService, EnergyAverageService],
})
export class HierarchyModule {}
