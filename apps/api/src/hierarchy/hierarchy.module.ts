import { Module } from '@nestjs/common';
import { BalanceController } from './balance.controller';
import { BalanceService } from './balance.service';
import { NodeEnergyController } from './node-energy.controller';
import { NodeEnergyService } from './node-energy.service';
import { HierarchyController, SitesController } from './hierarchy.controller';
import { HierarchyService } from './hierarchy.service';

@Module({
  controllers: [HierarchyController, SitesController, BalanceController, NodeEnergyController],
  providers: [HierarchyService, BalanceService, NodeEnergyService],
  exports: [HierarchyService, BalanceService],
})
export class HierarchyModule {}
