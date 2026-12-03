import { Module } from '@nestjs/common';
import { BalanceController } from './balance.controller';
import { BalanceService } from './balance.service';
import { HierarchyController } from './hierarchy.controller';
import { HierarchyService } from './hierarchy.service';

@Module({
  controllers: [HierarchyController, BalanceController],
  providers: [HierarchyService, BalanceService],
  exports: [HierarchyService, BalanceService],
})
export class HierarchyModule {}
