import { Module } from '@nestjs/common';
import { HierarchyModule } from '../hierarchy/hierarchy.module';
import { NodeEnergyService } from '../hierarchy/node-energy.service';
import { HistoryModule } from '../history/history.module';
import { ProductionCalendarModule } from '../production-calendar/production-calendar.module';
import { SettingsModule } from '../settings/settings.module';
import { CostController } from './cost.controller';
import { CostService } from './cost.service';
import { TariffChangeService } from './tariff-change.service';
import { TariffVersionsService } from './tariff-versions.service';

/** Tariff storage (system setting `tariff_doc`) and PKR cost from TOU energy, MDI and the fixed charge. */
@Module({
  imports: [SettingsModule, HierarchyModule, HistoryModule, ProductionCalendarModule],
  controllers: [CostController],
  providers: [CostService, TariffVersionsService, TariffChangeService, NodeEnergyService],
  exports: [CostService, TariffVersionsService],
})
export class CostModule {}
